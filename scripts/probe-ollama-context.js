'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');

const MARKERS = Object.freeze({ first: 'CARMINE-407', middle: 'INDIGO-618', last: 'AMBER-932' });
const INSTRUCTION = 'Read the three CHECK fields in the following block. Return only one JSON object with keys first, middle and last and their exact values. Use null for a field you cannot see.';

function fixture(name, lines) {
  const padding = Array.from({ length: lines }, (_, i) =>
    'Record ' + (i + 1) + ': catalog item, ordinary product description and sample stock data.');
  const half = Math.floor(lines / 2);
  const probe = [
    INSTRUCTION,
    'CHECK first = ' + MARKERS.first,
    ...padding.slice(0, half),
    'CHECK middle = ' + MARKERS.middle,
    ...padding.slice(half),
    'CHECK last = ' + MARKERS.last,
    'Return only the JSON object described above.',
  ].join('\n');
  return { name, probe, paddingLines: lines };
}

function integer(value, name, min, max) {
  const n = Number(value);
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(name + ' must be an integer between ' + min + ' and ' + max);
  }
  return n;
}

function configFromEnv(env) {
  const base = new URL(env.CONTEXT_PROBE_URL || 'http://127.0.0.1:11434');
  if (!['http:', 'https:'].includes(base.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)
    || base.username || base.password || base.pathname !== '/' || base.search || base.hash) {
    throw new Error('CONTEXT_PROBE_URL must be an Ollama loopback origin, e.g. http://127.0.0.1:11434');
  }
  const low = integer(env.CONTEXT_PROBE_LOW || '2048', 'CONTEXT_PROBE_LOW', 256, 32768);
  const high = integer(env.CONTEXT_PROBE_HIGH || '8192', 'CONTEXT_PROBE_HIGH', 256, 32768);
  if (low >= high) throw new Error('CONTEXT_PROBE_HIGH must exceed CONTEXT_PROBE_LOW');
  return {
    origin: base.origin,
    model: env.MODEL_NAME || 'llama3.1:8b',
    low,
    high,
    paddingLines: integer(env.CONTEXT_PROBE_PADDING || '400', 'CONTEXT_PROBE_PADDING', 32, 2048),
    timeoutMs: integer(env.MODEL_TIMEOUT_MS || '120000', 'MODEL_TIMEOUT_MS', 100, 900000),
  };
}

function scoreMarkers(answer) {
  const obj = (() => {
    try { return JSON.parse(answer); } catch { return null; }
  })();
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { answerStatus: 'invalid_json', markers: null };
  }
  return {
    answerStatus: 'parsed',
    markers: Object.fromEntries(Object.entries(MARKERS)
      .map(([key, expected]) => [key, Object.hasOwn(obj, key) && obj[key] === expected])),
  };
}

const tokenCount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

async function requestProbe(config, condition, sample, fetchImpl = fetch) {
  const native = condition.endpoint === 'native';
  const body = native
    ? { model: config.model, prompt: sample.probe, stream: false,
      options: { num_ctx: condition.numCtx, temperature: 0, num_predict: 128 } }
    : { model: config.model, messages: [{ role: 'user', content: sample.probe }], temperature: 0 };
  const endpoint = native ? '/api/generate' : '/v1/chat/completions';
  const row = {
    fixture: sample.name, paddingLines: sample.paddingLines, endpoint, requestedNumCtx: condition.numCtx,
    promptBytes: Buffer.byteLength(sample.probe),
    promptSha256: createHash('sha256').update(sample.probe).digest('hex'),
  };
  try {
    const response = await fetchImpl(config.origin + endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      redirect: 'error', signal: AbortSignal.timeout(config.timeoutMs),
    });
    if (!response.ok) throw new Error('HTTP ' + response.status + ': ' + (await response.text()).slice(0, 250));
    const data = await response.json();
    const answer = native ? data.response : data.choices?.[0]?.message?.content;
    if (typeof answer !== 'string') throw new Error('Model did not return answer text');
    return { ...row, status: 'completed', responseModel: typeof data.model === 'string' ? data.model : null,
      promptTokens: tokenCount(native ? data.prompt_eval_count : data.usage?.prompt_tokens),
      answerTokens: tokenCount(native ? data.eval_count : data.usage?.completion_tokens),
      finishReason: native ? data.done_reason ?? null : data.choices?.[0]?.finish_reason ?? null,
      ...scoreMarkers(answer.trim()), answer: answer.slice(0, 600) };
  } catch (error) {
    return { ...row, status: 'api_error', error: error.message, promptTokens: null, answerTokens: null, markers: null };
  }
}

async function runProbe(config, fetchImpl = fetch) {
  const result = { schemaVersion: 1, startedAt: new Date().toISOString(), config, rows: [] };
  for (const sample of [fixture('short', 4), fixture('long', config.paddingLines)]) {
    for (const condition of [
      { endpoint: 'compatible', numCtx: null },
      { endpoint: 'native', numCtx: config.low },
      { endpoint: 'native', numCtx: config.high },
    ]) {
      result.rows.push(await requestProbe(config, condition, sample, fetchImpl));
    }
  }
  return result;
}

async function main() {
  const config = configFromEnv(process.env);
  const path = process.env.CONTEXT_PROBE_RESULTS || 'ollama-context-probe-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json';
  // Claim a fresh path before contacting the model; do not replace prior runs.
  const file = await fs.open(path, 'wx');
  try {
    const result = await runProbe(config);
    await file.writeFile(JSON.stringify(result, null, 2) + '\n');
    console.table(result.rows.map(({ fixture, endpoint, requestedNumCtx, promptTokens, markers, status }) =>
      ({ fixture, endpoint, requestedNumCtx, promptTokens, first: markers?.first, middle: markers?.middle, last: markers?.last, status })));
    console.log('Saved: ' + path);
    if (result.rows.some(row => row.status !== 'completed')) process.exitCode = 2;
  } finally {
    await file.close();
  }
}

if (require.main === module) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { configFromEnv, fixture, MARKERS, requestProbe, runProbe, scoreMarkers };
