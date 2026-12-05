'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { createServer } = require('node:http');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { planPilot, readModelInfo } = require('../scripts/run-mind2web-pilot');
const cli = path.join(__dirname, '../scripts/run-mind2web-pilot.js');
const root = path.join(__dirname, '../output_mind2web');
const cfg = require('../configs/mind2web-three-formats.json');

test('plans pinned Tesla fixture with three formats and unchanged prompts across contexts', () => {
  const p = planPilot(cfg, root);
  assert.equal(p.jobs.length, 12);
  assert.equal(p.manifest[0].tableCount, 0);
  assert(p.manifest[0].inputs.raw.bytes > p.manifest[0].inputs.html.bytes);
  for (const task of ['element', 'actiontype']) for (const format of cfg.formats) {
    const match = p.jobs.filter(x => x.row.task === task && x.row.format === format);
    assert.equal(match.length, 2);
    assert.equal(match[0].row.promptSha256, match[1].row.promptSha256);
  }
  assert(p.jobs.filter(j => j.row.task === 'element').every(j => j.row.literalLabelInQuestion));
  assert.throws(() => planPilot({ ...cfg, cases: ['../wrong'] }, root), /case list/);
  assert.throws(() => planPilot({ ...cfg, baseUrl: 'https://example.org/v1' }, root), /local Ollama/);
});

test('Ollama verification rejects missing weights or explicit context and normalizes parameter order', () => {
  const m = { modelfile: 'FROM /blob/sha256-' + 'a'.repeat(64), template: 'test',
    parameters: 'temperature 0\nnum_ctx 4096\nnum_predict 128' };
  assert.equal(readModelInfo(m).context, 4096);
  assert.equal(readModelInfo(m).otherParametersSha256,
    readModelInfo({ ...m, parameters: 'num_predict 128\nnum_ctx 16384\ntemperature 0' }).otherParametersSha256);
  assert.throws(() => readModelInfo({ ...m, parameters: '' }), /could not verify/);
  assert.throws(() => readModelInfo({ ...m, modelfile: 'FROM something' }), /could not verify/);
});

test('CLI uses one chat endpoint, supports a third model, and separates API errors and wrong answers', async t => {
  const fixture = await mkdtemp(path.join(tmpdir(), 'mind2web-pilot-'));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const models = [...cfg.arms, { id: 'reasoner', model: 'test-reasoner', context: 16384 }];
  let mismatch = false;
  const chats = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    res.setHeader('Content-Type', 'application/json');
    const a = models.find(arm => arm.model === body.model);
    if (req.url === '/api/show') {
      const weights = a.id === 'reasoner' || (mismatch && a.id === 'ctx16384') ? 'f' : 'b';
      res.end(JSON.stringify({ modelfile: 'FROM /blob/sha256-' + weights.repeat(64), template: 'chat template',
        parameters: 'num_ctx ' + a.context + '\nnum_predict 128' }));
      return;
    }
    chats.push({ url: req.url, body });
    const message = body.messages[0].content;
    const action = message.includes('Which type of interaction');
    if (a.id === 'ctx4096' && action && chats.filter(x => x.body.model === body.model).length === 4) {
      res.statusCode = 503; res.end('{}'); return;
    }
    const answer = action ? (a.id === 'reasoner' ? 'TYPE' : 'CLICK') : 'Model S';
    res.end(JSON.stringify({ choices: [{ message: { content: answer } }],
      usage: { prompt_tokens: 100, completion_tokens: 3, total_tokens: 103 } }));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const config = path.join(fixture, 'cfg.json');
  const out = path.join(fixture, 'report.json');
  const mockUrl = 'http://127.0.0.1:' + server.address().port + '/v1';
  const env = { ...process.env };
  const run = file => promisify(execFile)(process.execPath, [cli, config, file], { env, timeout: 15000 });
  fs.writeFileSync(config, JSON.stringify({ ...cfg, root, arms: models, baseUrl: mockUrl }));
  await assert.rejects(run(out), { code: 2 });
  const data = JSON.parse(fs.readFileSync(out));
  assert.equal(chats.length, 18);
  assert(chats.every(x => x.url === '/v1/chat/completions' && x.body.temperature === 0));
  assert.equal(data.rows.filter(r => r.status === 'api_error').length, 1);
  assert.equal(data.rows.filter(r => r.failure === 'wrong_answer').length, 3);
  assert.equal(data.rows.filter(r => r.correct === true).length, 14);
  const paired = data.summary.pairings.find(x => x.type === 'model' && x.task === 'actiontype' && x.left[1] === 'html');
  assert.equal(paired.complete, 1);
  assert.equal(paired.leftOnlyCorrect, 1);
  assert.equal(paired.measuredPromptPairs, 1);
  assert(data.summary.groups.some(x => x.dimension === 'table' && x.value === false));
  assert(data.summary.groups.some(x => x.dimension === 'complexity' && x.value === '0–24'));
  const total = chats.length;
  await assert.rejects(run(out), { code: 1 });
  mismatch = true;
  await assert.rejects(run(path.join(fixture, 'mismatched.json')), /differ beyond num_ctx/);
  assert.equal(chats.length, total);
});

test('table group uses rendered page and label evidence is only a literal-match flag', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pilot-table-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const f = path.join(dir, 'fixture_table');
  fs.mkdirSync(f);
  fs.writeFileSync(path.join(f, 'raw.html'), '<table><tr><td><a href="/">Buy Now</a></td></tr></table>');
  fs.writeFileSync(path.join(f, 'cleaned.html'), '<table><tr><td>Buy Now</td></tr></table>');
  fs.writeFileSync(path.join(f, 'aria.yaml'), '- link "Other"');
  fs.writeFileSync(path.join(f, 'ground_truth.json'), JSON.stringify({ questions: [
    { id: 'element', question: 'How do I order?', expectedAnswer: 'Buy Now' },
    { id: 'actiontype', question: 'Use target Buy Now.', expectedAnswer: 'CLICK' },
  ] }));
  const p = planPilot({ ...cfg, cases: ['fixture_table'] }, dir);
  assert.equal(p.manifest[0].hasTable, true);
  assert.equal(p.manifest[0].tableCount, 1);
  assert.equal(p.manifest[0].interactiveCount, 1);
  const evidence = Object.fromEntries(p.jobs.filter(j => j.row.task === 'element').map(j =>
    [j.row.format, [j.row.literalLabelInInput, j.row.literalLabelInQuestion]]));
  assert.deepEqual(evidence, { html: [true, false], aria: [false, false], raw: [true, false] });
});
