'use strict';
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { makePlan, summarize } = require('./run-html-tag-ablation');
const { scoreAnswer } = require('../src/evaluation/scorers');
const hash = value => createHash('sha256').update(value).digest('hex');
const options = context => ({ num_ctx: context, temperature: 0, seed: 42, num_predict: 64 });

function jobsByPageAndCondition(plan) {
  return plan.pages.flatMap(({ id }) => {
    const rows = plan.jobs.filter(j => j.id === id);
    return [...new Set(rows.map(j => j.condition))].flatMap(v => rows.filter(j => j.condition === v));
  });
}

async function main() {
  const [cfg, model, referenceFile, output, ...extra] = process.argv.slice(2);
  if (!cfg || !model || !referenceFile || !output || extra.length) throw Error('usage: node scripts/run-html-tag-model-followup.js <config.json> <model:tag> <prior-results.json> <new-results.json>');
  const plan = makePlan({ ...JSON.parse(fs.readFileSync(cfg, 'utf8')), model });
  const reference = JSON.parse(fs.readFileSync(referenceFile, 'utf8'));
  const jobs = jobsByPageAndCondition(plan);
  const key = x => JSON.stringify([x.id, x.task, x.condition, x.promptSha256]);
  const ref = new Set(reference.planned.map(key));
  if (ref.size !== jobs.length || jobs.some(x => !ref.has(key(x))) ||
      JSON.stringify(options(plan.context)) !== JSON.stringify(reference.options)) throw Error('prompts or model options differ from the baseline');
  const u = new URL(process.env.TAG_LAB_OLLAMA ?? 'http://127.0.0.1:11434');
  if (u.protocol !== 'http:' || u.hostname !== '127.0.0.1' || u.username || u.password || u.pathname !== '/' || u.search || u.hash) throw Error('only local Ollama on 127.0.0.1 is supported');
  async function api(url, body, timeout = 15000) {
    const res = await fetch(new URL(url, u), {
      method: body ? 'POST' : 'GET',
      ...(body ? {headers:{'content-type':'application/json'}, body:JSON.stringify(body)} : {}),
      redirect:'error', signal:AbortSignal.timeout(timeout)
    });
    if (!res.ok) {
      const e = Error('Ollama ' + url + ' HTTP ' + res.status + ': ' + (await res.text()).slice(0, 300));
      e.retryable = res.status >= 500 || res.status === 429;
      throw e;
    }
    return res.json();
  }
  const [version, tags, show] = await Promise.all([api('/api/version'), api('/api/tags'), api('/api/show', { model })]);
  const tag = tags.models.find(m => m.name === model);
  if (!tag?.digest) throw Error('model not available in the local Ollama registry');
  const manifest = {
    model, modelDigest:tag.digest, modelDetails:show.details, templateSha256:hash(show.template ?? ''),
    ollamaVersion:version.version, endpoint:'/api/chat', referenceSha256:hash(fs.readFileSync(referenceFile)),
    context:plan.context, budget:plan.budget, options:options(plan.context), pages:plan.pages, variants:plan.variants,
    planned:jobs.map(({prompt,...j})=>j)
  };
  const sig = hash(JSON.stringify(manifest));
  let report;
  if (fs.existsSync(output)) {
    report = JSON.parse(fs.readFileSync(output,'utf8'));
    if (report.signature !== sig) throw Error('saved run metadata differs, choose a new output file');
    if (report.finishedAt) throw Error('output already contains a finished run');
    if (!report.rows.every((r,i)=>key(r)===key(jobs[i]))) throw Error('invalid report row order');
  } else {
    report = {...manifest, signature:sig, startedAt:new Date().toISOString(), rows:[], summary:[]};
    fs.writeFileSync(output, JSON.stringify(report,null,2)+'\n', {flag:'wx'});
  }
  const save = () => {
    const t = output + '.' + process.pid + '.tmp';
    fs.writeFileSync(t, JSON.stringify(report,null,2)+'\n', {flag:'wx'});
    fs.renameSync(t,output);
  };
  for (const {prompt,...job} of jobs.slice(report.rows.length)) {
    const attempts=[];
    let row;
    for (let a=1; a<=2; a++) {
      const start=Date.now();
      try {
        const res=await api('/api/chat',{model,messages:[{role:'user',content:prompt}],stream:false,keep_alive:'30m',options:manifest.options},720000);
        const answer=res.message?.content?.trim();
        if(typeof answer!=='string'||res.done!==true)throw Error('incomplete model response');
        attempts.push({status:'completed',ms:Date.now()-start});
        row={...job,status:'completed',answer,correct:scoreAnswer(answer,job.expected,job.scoringType),promptTokens:res.prompt_eval_count??null,completionTokens:res.eval_count??null,doneReason:res.done_reason,attempts};
        break;
      } catch(e) {
        attempts.push({status:'api_error',error:String(e.message),ms:Date.now()-start});
        if(a===2||e.retryable===false){row={...job,status:'api_error',correct:null,attempts};break;}
        await new Promise(resolve=>setTimeout(resolve,1500));
      }
    }
    report.rows.push(row);
    report.summary=summarize(report.rows,plan.variants);
    save();
    console.error(model,report.rows.length+'/'+jobs.length,job.id,job.task,job.condition,row.status);
  }
  report.finishedAt=new Date().toISOString();
  save();
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={jobsByPageAndCondition, options};
