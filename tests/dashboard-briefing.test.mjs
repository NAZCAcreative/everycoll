import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { createBriefingHandler, validateSignup } from '../dashboard/briefing-subscriptions.mjs';

const sample = {email:' Reader@Example.Test ',country:'KR',topics:['music','gaming','music'],consent:true};
const subscription = '/api/briefing/subscription';
async function call(handler,method,{path=subscription,body,cookie,origin='http://localhost:3008'}={}) {
  const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
  Object.assign(req,{method,headers:{host:'localhost:3008',origin,cookie,'content-type':'application/json'},socket:{remoteAddress:'127.0.0.1'}});
  const result = {};
  await handler(req,{writeHead(status,headers){Object.assign(result,{status,headers});},end(value){result.json=JSON.parse(value);}},new URL(path,origin));
  if (result.headers['Set-Cookie']) result.cookie=result.headers['Set-Cookie'].split(';')[0];
  return result;
}

test('signup validates the supported interests, consent and address', () => {
  assert.deepEqual(validateSignup(sample,true),{email:'reader@example.test',country:'KR',topics:['music','gaming'],consent:true});
  for (const [key,value,error] of [['email','not-an-email','email'],['email','a@bad..test','email'],['consent',false,'consent'],
    ['topics',[],'topics'],['topics',['unknown'],'topics'],['country','XX','country']]) {
    assert.throws(()=>validateSignup({...sample,[key]:value},true),{code:error});
  }
});

test('a configured HTTPS origin works through a reverse proxy and keeps the management cookie secure', async () => {
  const origin='https://briefing.example.test';
  const handler=createBriefingHandler({publicOrigin:origin,storage:async()=>({})});
  const guest=await call(handler,'GET',{origin});
  assert.match(guest.headers['Set-Cookie'],/; Secure/);
  assert.equal((await call(handler,'POST',{origin,body:sample,cookie:guest.cookie})).status,202);
  assert.equal((await call(handler,'POST',{body:sample,cookie:guest.cookie})).status,403);
});

test('editions validate and cache exact dates, while private history needs the subscriber cookie', async () => {
  const settings=[];
  const handler=createBriefingHandler({storage:async(action,handle,options)=>{
    settings.push({action,handle,options});
    return action==='preview' ? {status:'succeeded',archiveDate:options.date} : {issue:null,availableDates:[]};
  }});
  const path='/api/briefing/edition?country=KR&topic=gaming&date=2026-11-28';
  assert.equal((await call(handler,'GET',{path})).json.chart.archiveDate,'2026-11-28');
  await call(handler,'GET',{path});
  assert.equal(settings.length,1); assert.equal(settings[0].handle,null);
  assert.equal((await call(handler,'GET',{path:path.replace('11-28','02-30')})).status,400);
  assert.equal((await call(handler,'GET',{path:path+'&country=US'})).status,400);
  assert.equal((await call(handler,'POST',{path})).status,405);
  assert.equal((await call(handler,'GET',{path:'/api/briefing/issues'})).json.issue,null);
  const cookie=(await call(handler,'GET')).cookie;
  await call(handler,'GET',{cookie,path:'/api/briefing/issues?date=2026-11-28'});
  assert.equal(settings.at(-1).action,'issues'); assert.equal(settings.at(-1).handle.length,64);
  assert.deepEqual(validateSignup({...sample,trackedTerms:[' Tea ','tea','차']},true).trackedTerms,['Tea','차']);
  assert.throws(()=>validateSignup({...sample,trackedTerms:['\ncoffee']},true),{code:'tracked_terms'});
});

test('a browser can register, manage and cancel a real SQL signup, with isolated anonymous handles and idempotent repeats', async () => {
  const db=new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create schema everycoll');
    await db.exec(await readFile(new URL('../supabase/migrations/20261129020000_everycoll_briefing_signups.sql',import.meta.url),'utf8'));
    const handler=createBriefingHandler({storage:async(op,hash,settings)=>
      (await db.query('select everycoll.briefing_signup($1,$2,$3::jsonb) as r',[op,hash,JSON.stringify(settings)])).rows[0].r});
    const catalog=await call(handler,'GET',{path:'/api/briefing/options'});
    assert.equal(catalog.json.countries.length,10); assert.equal(catalog.json.topics.length,20);
    const guest=await call(handler,'GET');
    assert.equal(guest.json.subscription,null);
    assert.match(guest.headers['Set-Cookie'],/HttpOnly; SameSite=Strict/);
    const cookie=guest.cookie;
    const post=await call(handler,'POST',{cookie,body:sample});
    assert.equal(post.status,202);
    assert.equal((await call(handler,'POST',{cookie,body:sample})).status,202);
    const other=(await call(handler,'GET')).cookie;
    assert.deepEqual((await call(handler,'POST',{cookie:other,body:{...sample,topics:['hobby']}})).json,post.json);
    assert.equal((await call(handler,'GET',{cookie:other})).json.subscription,null);
    assert.equal((await call(handler,'PATCH',{cookie:other,body:{country:'US',topics:['travel']}})).status,404);
    await call(handler,'DELETE',{cookie:other});
    assert.deepEqual((await call(handler,'GET',{cookie})).json.subscription,{country:'KR',topics:['gaming','music'],maskedEmail:'r…@example.test'});
    assert.equal((await call(handler,'PATCH',{cookie,body:{country:'US',topics:['travel']}})).status,200);
    assert.deepEqual((await call(handler,'GET',{cookie})).json.subscription.topics,['travel']);
    assert.equal((await call(handler,'DELETE',{cookie,origin:'https://other.test'})).status,403);
    assert.equal((await call(handler,'DELETE',{cookie})).status,200);
    assert.equal((await db.query('select count(*)::int as n from everycoll.briefing_signups')).rows[0].n,0);
    assert.equal((await db.query("select has_function_privilege('anon','everycoll.briefing_signup(text,text,jsonb)','execute') as allowed")).rows[0].allowed,false);
  } finally {await db.close();}
});

test('subscriber topics use reviewed evidence from the same edition and withhold old keyword claims when it is unavailable', async () => {
  const date='2026-11-29', slot=date+'T00:00:00Z';
  const old={status:'succeeded',code:'KR',topic:'business',archiveDate:date,keywords:[{term:'Inside Out'}],videos:[],videoCount:24,keywordCount:40};
  const reviewed={...old,categoryEvidenceVersion:2,sample:{version:1,state:'insufficient'},keywords:[],videos:[],videoCount:0,keywordCount:0,scheduledFor:slot};
  const issue={archiveDate:date,scheduledFor:slot,country:'KR',topics:[old],searches:[{term:'독립 검색'}]};
  const storage=async action=>action==='issues'?{issue,availableDates:[date]}:old;
  const path='/api/briefing/issues?date='+date,cookie='everycoll_briefing='+'a'.repeat(43);
  for (const [readEdition, status] of [[async()=>reviewed, 'succeeded'],
    [async()=>({...reviewed,scheduledFor:date+'T01:00:00Z'}),'classification_pending'],[undefined,'classification_pending']]) {
    const handler=createBriefingHandler({storage,readEdition});
    const returned=(await call(handler,'GET',{path,cookie})).json.issue;
    assert.deepEqual(returned.searches,issue.searches);
    assert.equal(returned.topics[0].status,status);
    assert.deepEqual(returned.topics[0].keywords,[]);
  }
  assert.equal(old.keywords[0].term,'Inside Out');
});
