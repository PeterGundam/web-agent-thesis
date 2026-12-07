'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makePlan } = require('../scripts/run-html-tag-ablation');
const { jobsByPageAndCondition, options } = require('../scripts/run-html-tag-model-followup');
const config = require('../configs/mind2web-html-tags.json');
const referee = require('../docs/experiments/2026-12-07-html-tag-pilot.json');

test('follow-up retains all 36 input hashes and scoring rules, with same request parameters', () => {
  for (const model of ['qwen2.5:3b','gemma3:4b']) {
    const run = makePlan({...config,model});
    const jobs = jobsByPageAndCondition(run);
    const lookup = new Map(referee.planned.map(x=>[JSON.stringify([x.id,x.task,x.condition]), x]));
    assert.equal(jobs.length,36);
    assert.equal(new Set(jobs.map(x=>x.promptSha256)).size,36);
    assert.deepEqual(options(run.context),referee.options);
    for (const [i,j] of jobs.entries()) {
      assert.deepEqual(Object.fromEntries(Object.entries(j).filter(([k])=>k!=='prompt')),lookup.get(JSON.stringify([j.id,j.task,j.condition])));
      if(i%2===0) {
        assert.equal(jobs[i+1].id,j.id);
        assert.equal(jobs[i+1].condition,j.condition);
        assert.notEqual(jobs[i+1].task,j.task);
      }
    }
  }
});
