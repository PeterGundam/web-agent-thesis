'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { GROUPS, markupPieces, project, render, goldMention, makePlan, summarize } = require('../scripts/run-html-tag-ablation');

test('masking changes only selected opening/closing names, not text, attributes or other tags', () => {
  const parts = markupPieces('<div><button id="button" aria-label="X &amp; Y">button <span>X</span></button><a title="Go">A</a><input placeholder="Find"></div>');
  const base = render(parts);
  const controls = render(parts, GROUPS.controls);
  assert.equal(controls, base.replaceAll('<button id', '<x id').replaceAll('</button>', '</x>').replaceAll('<input placeholder', '<x placeholder'));
  assert.equal(render(parts, GROUPS.links), base.replaceAll('<a title', '<x title').replaceAll('</a>', '</x>'));
  assert.equal(render(parts, GROUPS.layout), base.replaceAll('<div>', '<x>').replaceAll('</div>', '</x>').replaceAll('<span>', '<x>').replaceAll('</span>', '</x>'));
  assert.match(controls, /aria-label="X &amp; Y">button /);
});

test('the prefix is chosen once by baseline UTF-8 bytes and no partial item is used', () => {
  const src = '<div><button>ééé</button><input title="X"></div>';
  const p = project(src, 21);
  assert.equal(render(p.parts), '<body><div><button>');
  assert.equal(render(p.parts, GROUPS.controls), '<body><div><x>');
  assert.equal(p.clipped, true);
});

test('gold phrase check is literal and boundary aware', () => {
  assert.equal(goldMention('Every Department store', 'Departments'), false);
  assert.equal(goldMention('<a aria-label="Advanced Search">', 'advanced search'), true);
  assert.equal(goldMention('Departments, next', 'Departments'), true);
  assert.equal(goldMention('RPG (main menu)', '(main menu)'), true);
});

test('checked-in pilot has unchanged questions across all treatments and non-leaked element targets', () => {
  const config = require('../configs/mind2web-html-tags.json');
  const plan = makePlan(config);
  assert.equal(plan.jobs.length, 36);
  for (const p of plan.pages) {
    assert.equal(p.goldInElementQuestion, false);
    assert.equal(p.goldInHtmlExcerpt, true);
    assert.ok(Object.values(p.renamedTagOccurrences).every(n => n > 0));
    for (const t of ['element', 'actiontype']) {
      const jobs = plan.jobs.filter(r => r.id === p.id && r.task === t);
      assert.equal(new Set(jobs.map(r => r.question)).size, 1);
      assert.equal(new Set(jobs.map(r => r.promptSha256)).size, 6);
    }
  }
});

test('paired scoring separates API failures and missing responses from model mistakes', () => {
  const rows = [
    {id:'a', task:'element', condition:'html', correct:true, status:'completed'},
    {id:'a', task:'element', condition:'links', correct:false, status:'completed'},
    {id:'b', task:'element', condition:'html', correct:true, status:'completed'},
    {id:'b', task:'element', condition:'links', status:'api_error'},
  ];
  assert.deepEqual(summarize(rows, ['html','links'])[0], {
    task:'element', condition:'links', bothRight:0, bothWrong:0, onlyHtml:1, onlyVariant:0, excluded:1
  });
});

test('CLI locks model settings, sends empty-page control, persists failures and protects existing runs', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const http = require('node:http');
  const { execFile } = require('node:child_process');
  const { promisify } = require('node:util');
  const exec = promisify(execFile);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'html-ablation-'));
  const requests = [];
  const reply = (res, body) => res.end(JSON.stringify(body));
  const server = http.createServer(async (req, res) => {
    if (req.url === '/api/version') return reply(res, {version:'mock'});
    if (req.url === '/api/tags') return reply(res, {models:[{name:'llama3.1:8b', digest:'test'}]});
    if (req.url === '/api/show') return reply(res, {template:'one template'});
    if (req.url !== '/api/chat') {res.statusCode = 404; return res.end();}
    let src = '';
    for await (const chunk of req) src += chunk;
    const body = JSON.parse(src);
    requests.push(body);
    if (requests.length === 2) {res.statusCode = 500; return res.end('simulated transport problem');}
    return reply(res, {message:{content:'Departments'},done:true,prompt_eval_count:123,eval_count:1});
  });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const conf = path.join(work, 'config.json');
    const out = path.join(work, 'report.json');
    fs.writeFileSync(conf, JSON.stringify({ cases:['06_shopping_menards'], model:'llama3.1:8b', context:8192, budget:3500, variants:['html','question_only'] }));
    const args = ['scripts/run-html-tag-ablation.js', conf, out], env = {...process.env, TAG_LAB_OLLAMA:'http://127.0.0.1:' + server.address().port};
    await exec(process.execPath, args, {env});
    const report = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(requests.length, 4);
    assert.equal(new Set(requests.map(r => JSON.stringify(r.options))).size, 1);
    assert.equal(requests.filter(r => r.messages[0].content.startsWith('Here is the content of a webpage:\n\n\n\nQuestion:')).length, 2);
    assert.equal(report.rows.filter(r => r.status === 'api_error').length, 1);
    assert.equal(report.rows.filter(r => r.status === 'completed' && r.correct).length, 1);
    await assert.rejects(exec(process.execPath, args, {env}), /EEXIST/);
    assert.equal(requests.length, 4);
  } finally {
    server.close();
    fs.rmSync(work, {recursive:true,force:true});
  }
});
