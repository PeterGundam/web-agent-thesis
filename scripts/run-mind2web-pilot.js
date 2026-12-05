'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { load } = require('cheerio');
const { askModel, buildPrompt } = require('../src/models/modelClient');
const { scoreAnswer, inferType } = require('../src/evaluation/scorers');

const FORMATS = { html: 'cleaned.html', aria: 'aria.yaml', raw: 'raw.html' };
const INTERACTIVE = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=menuitem],[role=textbox],[role=tab]';
const sha = value => createHash('sha256').update(value).digest('hex');
const unique = array => new Set(array).size === array.length;
const labelText = text => String(text).normalize('NFKC').replace(/\s+/g, ' ').toLowerCase().trim();

function planPilot(config, root) {
  const { cases, formats = ['html', 'aria'], arms, timeoutMs = 600000 } = config;
  const url = new URL(config.baseUrl || 'http://127.0.0.1:11434/v1');
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      || !['/v1', '/v1/'].includes(url.pathname) || url.username || url.password || url.search || url.hash) {
    throw Error('baseUrl must be a local Ollama HTTP URL ending /v1');
  }
  if (!Array.isArray(cases) || !cases.length || !unique(cases)
      || !cases.every(id => typeof id === 'string' && /^[a-z0-9][a-z0-9_-]+$/i.test(id))) throw Error('invalid case list');
  if (!Array.isArray(formats) || !unique(formats) || !formats.includes('html') || !formats.includes('aria')
      || formats.some(key => !Object.hasOwn(FORMATS, key))) throw Error('formats must include html and aria; raw is optional');
  if (!Array.isArray(arms) || arms.length < 2 || arms.length > 3 ||
      !arms.every(a => a && typeof a.id === 'string' && /^[\w-]+$/.test(a.id) && typeof a.model === 'string'
        && /^[\w./:-]+$/.test(a.model) && Number.isSafeInteger(a.context) && a.context >= 256 && a.context <= 131072)
      || !unique(arms.map(a => a.id)) || !unique(arms.map(a => a.model)) ||
      arms[0].context >= arms[1].context || (arms[2] && arms[2].context !== arms[1].context)) {
    throw Error('configure two distinct aliases in low/high order and optionally one other model at the high context');
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 1800000) throw Error('invalid timeoutMs');
  const manifest = [];
  const jobs = [];
  let questionIndex = 0;
  for (const id of cases) {
    const dir = path.join(root, id);
    const read = name => fs.readFileSync(path.join(dir, name), 'utf8');
    const truthSource = read('ground_truth.json');
    const truth = JSON.parse(truthSource);
    if (!Array.isArray(truth.questions) || truth.questions.length !== 2 || !unique(truth.questions.map(q => q.id))
        || !truth.questions.some(q => q.id === 'element') || !truth.questions.some(q => q.id === 'actiontype')
        || truth.questions.some(q => typeof q.question !== 'string' || !q.question.trim()
          || typeof q.expectedAnswer !== 'string' || !q.expectedAnswer.trim() || /^TODO/i.test(q.expectedAnswer.trim()))) {
      throw Error(id + ' needs one usable element and actiontype question each');
    }
    const rendered = read('raw.html');
    const inputs = Object.fromEntries(formats.map(f => [f, f === 'raw' ? rendered : read(FORMATS[f])]));
    if (Object.values(inputs).some(input => !input.trim())) throw Error('empty representation for ' + id);
    const $ = load(rendered);
    const interactiveCount = $(INTERACTIVE).length;
    const tableCount = $('table,[role=table],[role=grid]').length;
    const strata = {
      hasTable: tableCount > 0, tableCount, interactiveCount,
      complexity: interactiveCount < 25 ? '0–24' : interactiveCount < 100 ? '25–99' : '100+',
    };
    manifest.push({
      id, website: truth.website ?? null, groundTruthSha256: sha(truthSource),
      structuralSourceSha256: sha(rendered), ...strata,
      inputs: Object.fromEntries(formats.map(f => [f, { sha256: sha(inputs[f]), bytes: Buffer.byteLength(inputs[f]) }])),
    });
    for (const q of truth.questions) {
      const n = questionIndex++;
      const offset = n % formats.length;
      const orderedFormats = formats.slice(offset).concat(formats.slice(0, offset));
      for (const arm of n % 2 ? [...arms].reverse() : arms) {
        for (const format of orderedFormats) {
          const input = inputs[format];
          const expected = labelText(q.expectedAnswer);
          jobs.push({ input, row: {
            sequence: jobs.length + 1, caseId: id, task: q.id, question: q.question, expected: q.expectedAnswer,
            scoringType: inferType(q.id, q.expectedAnswer), arm: arm.id, model: arm.model, configuredContext: arm.context,
            format, ...strata, promptSha256: sha(buildPrompt(input, q.question)), inputSha256: sha(input),
            literalLabelInInput: q.id === 'element' ? labelText(input).includes(expected) : null,
            literalLabelInQuestion: q.id === 'element' ? labelText(q.question).includes(expected) : null,
          } });
        }
      }
    }
  }
  return { settings: { cases, formats, arms, baseUrl: url.origin + '/v1', timeoutMs }, manifest, jobs };
}

function readModelInfo(body) {
  const parameters = String(body.parameters ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const context = parameters.filter(p => /^num_ctx\s/.test(p));
  const from = String(body.modelfile ?? '').split(/\r?\n/).find(l => /^FROM\s/i.test(l));
  const modelDigest = from?.match(/sha256[:-]([0-9a-f]{64})/i)?.[1]?.toLowerCase();
  if (!modelDigest || context.length !== 1 || !/^num_ctx\s+\d+$/.test(context[0]) || !body.template) {
    throw Error('could not verify weights, template and explicit num_ctx from Ollama /api/show');
  }
  return {
    modelDigest, context: Number(context[0].split(/\s+/)[1]), templateSha256: sha(body.template),
    systemSha256: sha(String(body.system ?? '')),
    otherParametersSha256: sha(parameters.filter(p => !/^num_ctx\s/.test(p)).sort().join('\n')),
  };
}

async function verifyModels(settings) {
  const origin = new URL(settings.baseUrl).origin;
  const metadata = [];
  for (const arm of settings.arms) {
    const res = await fetch(origin + '/api/show', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: arm.model }), redirect: 'error', signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw Error('Ollama /api/show failed for ' + arm.model + ': HTTP ' + res.status);
    const info = readModelInfo(await res.json());
    if (info.context !== arm.context) throw Error('num_ctx mismatch for ' + arm.model);
    metadata.push({ ...arm, ...info });
  }
  for (const key of ['modelDigest', 'templateSha256', 'systemSha256', 'otherParametersSha256']) {
    if (metadata[0][key] !== metadata[1][key]) throw Error('context arms differ beyond num_ctx: ' + key);
  }
  return metadata;
}

function summarize(rows, settings) {
  const groups = new Map();
  for (const row of rows) {
    for (const [dimension, value] of [['all', 'all'], ['table', row.hasTable], ['complexity', row.complexity]]) {
      const labels = { arm: row.arm, format: row.format, task: row.task, dimension, value };
      const key = JSON.stringify(labels);
      if (!groups.has(key)) groups.set(key, { ...labels, completed: 0, correct: 0, wrong: 0, apiErrors: 0 });
      const group = groups.get(key);
      if (row.status !== 'completed') group.apiErrors++;
      else {
        group.completed++;
        if (row.correct) group.correct++;
        else group.wrong++;
      }
    }
  }
  const indices = new Map(rows.map(r => [JSON.stringify([r.caseId, r.task, r.arm, r.format]), r]));
  const pairings = [];
  const candidates = [];
  for (const arm of settings.arms) {
    for (let i = 0; i < settings.formats.length; i++) for (const f of settings.formats.slice(i + 1)) {
      candidates.push({ type: 'representation', left: [arm.id, settings.formats[i]], right: [arm.id, f] });
    }
  }
  for (const f of settings.formats) {
    candidates.push({ type: 'context', left: [settings.arms[0].id, f], right: [settings.arms[1].id, f] });
    if (settings.arms[2]) candidates.push({ type: 'model', left: [settings.arms[1].id, f], right: [settings.arms[2].id, f] });
  }
  for (const pair of candidates) for (const task of ['element', 'actiontype']) {
    let complete = 0, missingOrFailed = 0, leftOnlyCorrect = 0, rightOnlyCorrect = 0, measured = 0;
    let totalDelta = 0;
    for (const id of settings.cases) {
      const l = indices.get(JSON.stringify([id, task, ...pair.left]));
      const r = indices.get(JSON.stringify([id, task, ...pair.right]));
      if (l?.status !== 'completed' || r?.status !== 'completed') { missingOrFailed++; continue; }
      complete++;
      leftOnlyCorrect += Number(l.correct && !r.correct);
      rightOnlyCorrect += Number(r.correct && !l.correct);
      if (Number.isSafeInteger(l.promptTokens) && Number.isSafeInteger(r.promptTokens)) {
        measured++;
        totalDelta += r.promptTokens - l.promptTokens;
      }
    }
    pairings.push({ ...pair, task, complete, missingOrFailed, leftOnlyCorrect, rightOnlyCorrect,
      measuredPromptPairs: measured, meanPromptTokenDeltaRightMinusLeft: measured ? totalDelta / measured : null });
  }
  return { groups: [...groups.values()].map(g => ({ ...g, accuracy: g.completed ? g.correct / g.completed : null })), pairings };
}

async function main(args) {
  const [cfgFile, outFile, extra] = args;
  if (!cfgFile || !outFile || extra) throw Error('usage: node scripts/run-mind2web-pilot.js <config.json> <output.json|--plan>');
  const conf = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  const { settings, manifest, jobs } = planPilot(conf, conf.root ?? 'output_mind2web');
  const report = { schemaVersion: 1, startedAt: new Date().toISOString(), scoring: 'strict-v3',
    settings, manifest, plannedRequests: jobs.length, plan: jobs.map(j => j.row), rows: [] };
  if (outFile === '--plan') { console.log(JSON.stringify(report, null, 2)); return; }
  // Claim a new output path before later model requests; never overwrite a prior run.
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2), { flag: 'wx' });
  const save = () => {
    const staged = outFile + '.pilot-' + process.pid;
    fs.writeFileSync(staged, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    fs.renameSync(staged, outFile);
  };
  try {
    report.models = await verifyModels(settings);
    save();
    for (const { input, row } of jobs) {
      const start = Date.now();
      let result;
      try {
        const reply = await askModel({ content: input, question: row.question, baseUrl: settings.baseUrl,
          model: row.model, retries: 0, timeoutMs: settings.timeoutMs, redirect: 'error' });
        const correct = scoreAnswer(reply.answer, row.expected, row.scoringType);
        result = { status: 'completed', ...reply, correct, failure: correct ? null : 'wrong_answer' };
      } catch (err) {
        result = { status: 'api_error', error: err.message, correct: null, failure: 'api_error', promptTokens: null };
      }
      report.rows.push({ ...row, ...result, elapsedMs: Date.now() - start });
      report.summary = summarize(report.rows, settings);
      save();
      console.log(row.sequence + '/' + jobs.length, row.caseId, row.task, row.arm, row.format, result.status);
    }
    report.finishedAt = new Date().toISOString();
    save();
    if (report.rows.some(r => r.status !== 'completed')) process.exitCode = 2;
  } catch (error) {
    report.runError = error.message;
    save();
    throw error;
  }
}

module.exports = { planPilot, summarize, readModelInfo };
if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error('Mind2Web pilot:', error.message);
  process.exitCode = 1;
});
