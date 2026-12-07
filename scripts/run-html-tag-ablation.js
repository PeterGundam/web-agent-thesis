'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const cheerio = require('cheerio');
const { buildPrompt } = require('../src/models/modelClient');
const { inferType, scoreAnswer, normalizeLabel } = require('../src/evaluation/scorers');

const GROUPS = Object.freeze({
  controls: ['button', 'input', 'select', 'textarea', 'option', 'label', 'summary'],
  links: ['a'],
  layout: ['div', 'span'],
});
const VARIANTS = ['html', ...Object.keys(GROUPS), 'aria', 'question_only'];
const OMIT = new Set(['head', 'script', 'style', 'template', 'svg', 'noscript']);
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const KEEP_ATTR = /^(aria[-_][a-z][a-z0-9_-]*|role|type|placeholder|alt|title|for|tabindex|disabled|checked|selected|hidden|id)$/u;
const sha = s => createHash('sha256').update(s).digest('hex');
const bytes = s => Buffer.byteLength(s, 'utf8');
const escapeText = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = s => escapeText(s).replace(/"/g, '&quot;');

function markupPieces(html) {
  const $ = cheerio.load(html, { scriptingEnabled: false });
  const parts = [];
  function visit(node) {
    if (node.type === 'text') {
      const value = node.data.replace(/\s+/gu, ' ');
      if (value !== ' ') parts.push({ literal: escapeText(value) });
      return;
    }
    if (!node.name || OMIT.has(node.name)) return;
    const attrs = Object.entries(node.attribs ?? {}).filter(([name]) => KEEP_ATTR.test(name));
    parts.push({ prefix: '<', name: node.name, suffix: attrs.map(([k, v]) => ' ' + k + '="' + escapeAttr(v) + '"').join('') + '>' });
    for (const child of node.children ?? []) visit(child);
    if (!VOID.has(node.name)) parts.push({ prefix: '</', name: node.name, suffix: '>' });
  }
  const body = $('body').get(0);
  if (body) visit(body);
  return parts;
}

function render(parts, group = []) {
  const masked = new Set(group);
  return parts.map(p => p.literal ?? (p.prefix + (masked.has(p.name) ? 'x' : p.name) + p.suffix)).join('');
}

function project(html, budget) {
  const source = markupPieces(html);
  let used = 0;
  const parts = [];
  for (const p of source) {
    const s = render([p]);
    if (used + bytes(s) > budget) break;
    used += bytes(s);
    parts.push(p);
  }
  return { parts, clipped: parts.length < source.length, fullBytes: bytes(render(source)) };
}

function goldMention(haystack, needle) {
  const n = normalizeLabel(needle).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return Boolean(n) && new RegExp('(?<![\\p{L}\\p{N}])' + n + '(?![\\p{L}\\p{N}])', 'u').test(normalizeLabel(haystack));
}

function makePlan(config) {
  const { cases, budget, model, context, variants = VARIANTS, root = 'output_mind2web' } = config;
  if (!Array.isArray(cases) || !cases.length || !cases.every(c => /^[a-z0-9_-]+$/i.test(c)) || new Set(cases).size !== cases.length) throw Error('invalid cases');
  if (!Number.isSafeInteger(budget) || budget < 128 || budget > 120000 || ![4096, 8192, 16384, 32768].includes(context) || typeof model !== 'string' || !/^[a-z0-9_./:-]+$/i.test(model)) throw Error('invalid budget, context or model');
  if (!Array.isArray(variants) || !variants.includes('html') || new Set(variants).size !== variants.length || variants.some(x => !VARIANTS.includes(x))) throw Error('invalid variants');
  const jobs = [], pages = [];
  for (const [i, id] of cases.entries()) {
    const dir = path.join(root, id);
    const [raw, aria, gt] = ['cleaned.html', 'aria.yaml', 'ground_truth.json'].map(f => fs.readFileSync(path.join(dir, f), 'utf8'));
    const { parts, clipped, fullBytes } = project(raw, budget);
    const contexts = { html: render(parts), aria, question_only: '' };
    const renamed = {};
    for (const [group, tags] of Object.entries(GROUPS)) {
      contexts[group] = render(parts, tags);
      renamed[group] = parts.filter(p => tags.includes(p.name)).length;
    }
    const qs = JSON.parse(gt).questions;
    if (!Array.isArray(qs) || qs.length !== 2 || !['element', 'actiontype'].every(t => qs.filter(q => q.id === t).length === 1)) throw Error('expected two standard questions for ' + id);
    const gold = qs.find(q => q.id === 'element').expectedAnswer;
    pages.push({ id, gold, goalAction: qs.find(q => q.id === 'actiontype').expectedAnswer, goldInElementQuestion: goldMention(qs.find(q => q.id === 'element').question, gold),
      goldInHtmlExcerpt: goldMention(contexts.html, gold), goldInStoredAria: goldMention(aria, gold), clipped, fullProjectedBytes: fullBytes, renamedTagOccurrences: renamed,
      sourceSha256: { cleanedHtml: sha(raw), aria: sha(aria), groundTruth: sha(gt) },
      inputs: Object.fromEntries(variants.map(v => [v, { bytes: bytes(contexts[v]), sha256: sha(contexts[v]) }])) });
    for (const [qi, q] of qs.entries()) {
      const r = (i + qi) % variants.length;
      for (const v of variants.slice(r).concat(variants.slice(0, r))) {
        const prompt = buildPrompt(contexts[v], q.question);
        jobs.push({ id, task: q.id, condition: v, expected: q.expectedAnswer, question: q.question, scoringType: inferType(q.id, q.expectedAnswer), promptSha256: sha(prompt), prompt });
      }
    }
  }
  return { model, context, budget, variants, pages, jobs };
}

function summarize(rows, variants) {
  const paired = [];
  for (const task of ['element', 'actiontype']) for (const condition of variants.filter(v => v !== 'html')) {
    const left = rows.filter(r => r.task === task && r.condition === 'html');
    let bothRight = 0, bothWrong = 0, onlyHtml = 0, onlyVariant = 0, excluded = 0;
    for (const a of left) {
      const b = rows.find(r => r.id === a.id && r.task === task && r.condition === condition);
      if (a.status !== 'completed' || b?.status !== 'completed') { excluded++; continue; }
      if (a.correct && b.correct) bothRight++;
      else if (a.correct) onlyHtml++;
      else if (b.correct) onlyVariant++;
      else bothWrong++;
    }
    paired.push({ task, condition, bothRight, bothWrong, onlyHtml, onlyVariant, excluded });
  }
  return paired;
}

async function run(plan, output) {
  const origin = new URL(process.env.TAG_LAB_OLLAMA ?? 'http://127.0.0.1:11434');
  if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) throw Error('only local Ollama on 127.0.0.1 is supported');
  const api = async (endpoint, body, ms = 12000) => {
    const res = await fetch(new URL(endpoint, origin), {
      method: body ? 'POST' : 'GET', ...(body ? {headers:{'content-type':'application/json'}, body:JSON.stringify(body)} : {}),
      signal: AbortSignal.timeout(ms), redirect: 'error',
    });
    if (!res.ok) throw Error('Ollama ' + endpoint + ': HTTP ' + res.status + ' ' + (await res.text()).slice(0, 300));
    return res.json();
  };
  const ver = await api('/api/version');
  const show = await api('/api/show', { model: plan.model });
  const tags = await api('/api/tags');
  const tag = tags.models.find(m => [plan.model, plan.model + ':latest'].includes(m.name));
  if (!tag?.digest) throw Error('model not present in local registry');
  const options = { num_ctx: plan.context, temperature: 0, seed: 42, num_predict: 64 };
  const { jobs, ...design } = plan;
  const report = { schemaVersion: 1, startedAt: new Date().toISOString(), ollamaVersion: ver.version, modelDigest: tag.digest,
    modelDetails: show.details, templateSha256: sha(show.template ?? ''), endpoint: '/api/chat', options, ...design,
    planned: jobs.map(({prompt, ...job}) => job), rows: [], summary: [] };
  const save = () => {
    const temp = output + '.' + process.pid + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    fs.renameSync(temp, output);
  };
  fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  for (const { prompt, ...row } of jobs) {
    const start = Date.now();
    try {
      const ans = await api('/api/chat', { model: plan.model, messages: [{ role:'user', content: prompt }], stream:false, keep_alive:'30m', options }, 720000);
      const answer = ans.message?.content?.trim();
      if (typeof answer !== 'string' || ans.done !== true) throw Error('invalid model response');
      report.rows.push({ ...row, status:'completed', answer, correct:scoreAnswer(answer, row.expected, row.scoringType), promptTokens:ans.prompt_eval_count ?? null, completionTokens:ans.eval_count ?? null, doneReason:ans.done_reason, totalMs:Date.now()-start });
    } catch (e) {
      report.rows.push({ ...row, status:'api_error', correct:null, error:String(e.message), totalMs:Date.now()-start });
    }
    report.summary = summarize(report.rows, plan.variants);
    save();
    console.error(report.rows.length + '/' + jobs.length, row.id, row.task, row.condition, report.rows.at(-1).status);
  }
  report.finishedAt = new Date().toISOString();
  save();
}

async function main() {
  const [filename, output, ...extra] = process.argv.slice(2);
  if (!filename || !output || extra.length) throw Error('usage: node scripts/run-html-tag-ablation.js <config.json> <results.json|--plan>');
  const plan = makePlan(JSON.parse(fs.readFileSync(filename, 'utf8')));
  if (output === '--plan') {
    const { jobs, ...design } = plan;
    console.log(JSON.stringify({ ...design, planned: jobs.map(({prompt, ...job}) => job) }, null, 2));
  } else await run(plan, output);
}

if (require.main === module) main().catch(e => {console.error(e.message); process.exitCode = 1;});
module.exports = { GROUPS, markupPieces, project, render, goldMention, makePlan, summarize };
