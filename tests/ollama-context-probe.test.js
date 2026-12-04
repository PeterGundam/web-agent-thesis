'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { mkdtemp, rm, readFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { configFromEnv, fixture, MARKERS, scoreMarkers } = require('../scripts/probe-ollama-context');

test('probe validates local origin, ordered windows and bounded filler', () => {
  assert.equal(configFromEnv({}).model, 'llama3.1:8b');
  assert.throws(() => configFromEnv({ CONTEXT_PROBE_URL: 'https://example.org' }), /loopback/);
  assert.throws(() => configFromEnv({ CONTEXT_PROBE_LOW: '8192' }), /must exceed/);
  assert.throws(() => configFromEnv({ CONTEXT_PROBE_PADDING: '90000' }), /integer/);
  const p = fixture('long', 400).probe;
  assert(p.indexOf(MARKERS.first) < p.indexOf(MARKERS.middle));
  assert(p.indexOf(MARKERS.middle) < p.indexOf(MARKERS.last));
});

test('marker scoring distinguishes invalid JSON from incorrect or absent markers', () => {
  assert.deepEqual(scoreMarkers(JSON.stringify(MARKERS)), { answerStatus: 'parsed', markers: { first: true, middle: true, last: true } });
  assert.deepEqual(scoreMarkers(JSON.stringify({ first: MARKERS.first + '1', last: null })), {
    answerStatus: 'parsed', markers: { first: false, middle: false, last: false },
  });
  assert.deepEqual(scoreMarkers('not JSON'), { answerStatus: 'invalid_json', markers: null });
});

test('CLI sends matched probes to both endpoints and saves errors separately', async t => {
  const calls = [];
  const srv = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const prompt = body.prompt ?? body.messages[0].content;
    calls.push({ url: req.url, body, prompt });
    res.setHeader('Content-Type', 'application/json');
    if (calls.length === 6) {
      res.statusCode = 503;
      res.end(JSON.stringify({ error: 'synthetic API failure' }));
    } else if (req.url === '/v1/chat/completions') {
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(MARKERS) } }], usage: { prompt_tokens: 150, completion_tokens: 11 } }));
    } else {
      res.end(JSON.stringify({ response: JSON.stringify({ first: null, middle: MARKERS.middle, last: MARKERS.last }), prompt_eval_count: 100 }));
    }
  });
  const dir = await mkdtemp(path.join(tmpdir(), 'context-probe-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await new Promise((resolve, reject) => { srv.once('error', reject); srv.listen(0, '127.0.0.1', resolve); });
  t.after(() => new Promise(resolve => srv.close(resolve)));
  const out = path.join(dir, 'report.json');
  const env = {
    ...process.env, CONTEXT_PROBE_URL: `http://127.0.0.1:${srv.address().port}`,
    CONTEXT_PROBE_RESULTS: out, CONTEXT_PROBE_LOW: '1024', CONTEXT_PROBE_HIGH: '4096',
    CONTEXT_PROBE_PADDING: '120', MODEL_NAME: 'test-model', MODEL_TIMEOUT_MS: '3000',
  };
  const cli = () => promisify(execFile)(process.execPath, [path.join(__dirname, '../scripts/probe-ollama-context.js')], { env, timeout: 10000 });
  await assert.rejects(cli(), { code: 2 });
  const saved = await readFile(out, 'utf8');
  const report = JSON.parse(saved);
  assert.equal(report.rows.length, 6);
  assert.deepEqual(calls.map(c => c.url), [
    '/v1/chat/completions', '/api/generate', '/api/generate',
    '/v1/chat/completions', '/api/generate', '/api/generate',
  ]);
  assert.deepEqual(calls.map(c => c.body.options?.num_ctx), [undefined, 1024, 4096, undefined, 1024, 4096]);
  assert(calls.every(c => c.body.model === 'test-model'));
  assert(calls.slice(0, 3).every(c => c.prompt === calls[0].prompt));
  assert(calls.slice(3).every(c => c.prompt === calls[3].prompt));
  assert.notEqual(calls[0].prompt, calls[3].prompt);
  assert(report.rows.slice(0, 3).every(r => r.promptSha256 === report.rows[0].promptSha256));
  assert(report.rows[0].promptBytes < report.rows[3].promptBytes);
  assert.equal(report.rows[0].promptTokens, 150);
  assert.equal(report.rows[1].answerTokens, null);
  assert.deepEqual(report.rows[1].markers, { first: false, middle: true, last: true });
  assert.equal(report.rows[5].status, 'api_error');
  assert.equal(report.rows[5].markers, null);
  assert.match(report.rows[5].error, /503/);
  await assert.rejects(cli(), { code: 1 });
  assert.equal(calls.length, 6);
  assert.equal(await readFile(out, 'utf8'), saved);
});
