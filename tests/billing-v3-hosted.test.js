import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { hostedJourney, HOSTED_V3_TARGET, parseHostedArguments, validateHostedTarget, runHostedVerification } from '../tools/verification/billing-v3-hosted.js';
import { createBillingV3Api } from '../apps/api/billing-v3.js';
import { ApiError } from '../apps/api/errors.js';
import { emptyModel, modelSchemaSQL } from '../packages/billing-v3/storage-schema.js';
import { createBillingV3Repository } from '../packages/billing-v3/repository.js';
import { executeWorkflow } from '../packages/billing-v3/workflow.js';
import { nativeD1 } from './helpers/billing-v3.js';

const now=()=> '2026-10-25T08:00:00.000Z',issuer=`https://securetoken.google.com/${HOSTED_V3_TARGET.projectId}`;
const settings={...HOSTED_V3_TARGET,apiKey:'synthetic-firebase-test-api-key'};
const credentials={owner:{email:'owner@example.test',password:'private-owner-password'},resident:{email:'resident@example.test',password:'private-resident-password'}};
const identity=actor=>({issuer,subject:`subject-${actor}`,email:actor==='A'?credentials.owner.email:credentials.resident.email});
function configs(){
  const production={account_id:'c9d3f72f5fb5c3a9a49c36259bfb50ae',name:'coliving-calculator',main:'apps/api/worker.js',workers_dev:true,preview_urls:false,
    vars:{APP_ORIGIN:'https://coliving-calculator.yujinyang1998.workers.dev',AUTH_PROVIDER:'firebase',BILLING_MODEL:'v3',FIREBASE_PROJECT_ID:'coliving-auth-production'},
    assets:{directory:'apps/client/dist/build/h5',binding:'ASSETS',not_found_handling:'single-page-application',run_worker_first:['/api','/api/*']},
    durable_objects:{bindings:[{name:'HOUSEHOLD_API',class_name:'HouseholdApi'}]},migrations:[{tag:'household-api-v1',new_sqlite_classes:['HouseholdApi']}],
    d1_databases:[{binding:'DB',database_name:'production-database',database_id:'6e2c8baf-8468-4bfa-83e2-08313d52f41d'}]};
  const config=structuredClone(production);config.name=HOSTED_V3_TARGET.worker;
  Object.assign(config.vars,{APP_ORIGIN:HOSTED_V3_TARGET.origin,APP_ENV:'staging',AUTH_PROVIDER:'firebase',FIREBASE_PROJECT_ID:HOSTED_V3_TARGET.projectId,BILLING_MODEL:'v3'});
  config.d1_databases=[{binding:'DB',migrations_dir:'database/billing-v3',database_name:'coliving-calculator-billing-v3-staging',database_id:HOSTED_V3_TARGET.databaseId}];
  const firebase={projectId:settings.projectId,apiKey:settings.apiKey,appOrigin:settings.origin,authDomain:`${settings.projectId}.firebaseapp.com`,appId:'1:123:web:abc'};
  return {production,config,firebase};
}
async function fixture(t,{verified=true,wrongIssuer=false,missingTrace=false,failAfterWrites=Infinity,periods=1}={}) {
  const db=nativeD1();db.sqlite.exec(modelSchemaSQL());t.after(()=>db.sqlite.close());
  let model=emptyModel({id:'synthetic-home',name:'Synthetic baseline',revision:0,primaryOwnerId:'A',currency:'SGD',writesPaused:false,
    policies:{internet:{method:'equal-people'},water:{method:'person-days'},gas:{method:'equal-people'}},checklistTemplate:['internet','water','gas'],roomNames:{room:'Shared'},entryPresets:[]});
  model.members=['A','B','C'].map(id=>({id,name:`Synthetic ${id}`,role:id==='A'?'owner':'resident',active:true,current:true,roomId:'room',tenancyStart:'2025-01-01'}));
  model.loginIdentities=['A','B'].map(id=>({id:`identity-${id}`,memberId:id,provider:'firebase',...identity(id),active:true}));
  model=executeWorkflow(model,'A',{type:'createInvoice',expectedRevision:0,commandId:'baseline-command',invoice:{id:'baseline-invoice',billingMonth:'2025-01',paidOn:'2025-02-01',
    bills:[{id:'baseline-bill',category:'internet',amount:'12.34',method:'equal-people',taxBasis:'inclusive',start:'2025-01-01',end:'2025-01-31',participantIds:['A','B']}]}}).state;
  model.notifications.push({id:'baseline-notice',recipientId:'B',type:'attendance-amended',status:'active',createdRevision:1,payload:{memberId:'B',changes:[]},history:[{at:'2025-02-01T00:00:00Z',actorId:'A'}]});
  for(let n=1;n<periods;n++){
    const start=new Date(Date.UTC(2030, n-1, 1)).toISOString().slice(0,10),end=new Date(Date.UTC(2030,n,0)).toISOString().slice(0,10);
    model.billingPeriods.push({...model.billingPeriods[0],id:`synthetic-period-${n}`,label:start.slice(0,7),start,end,order:n});
  }
  const repository=createBillingV3Repository(db);await repository.importModel(model);
  const tokens=new Map(),requests=[];let writes=0;
  // This is an offline HTTP-boundary fixture, not a hosted authentication claim.
  // Genuine REST sign-in and actual signature verification have separate tests.
  const api=createBillingV3Api({verifyIdentity:async request=>{
    const actor=tokens.get(request.headers.get('Authorization')?.slice(7));
    if(!actor)throw new ApiError('Unauthenticated',401,'AUTH');return identity(actor);
  }});
  const fetcher=async(url,options)=>{
    const parsed=new URL(url);requests.push({origin:parsed.origin,path:parsed.pathname,method:options.method});
    assert.equal(options.redirect,'manual');assert.equal(options.credentials,'omit');assert.ok(options.signal);
    if(parsed.origin==='https://identitytoolkit.googleapis.com') {
      const body=JSON.parse(options.body);
      if(parsed.pathname==='/v1/accounts:signInWithPassword'){
        const actor=body.email===credentials.owner.email?'A':'B',credential=actor==='A'?credentials.owner:credentials.resident;
        assert.equal(body.password,credential.password);assert.equal(body.returnSecureToken,true);
        const claims={iss:wrongIssuer?'https://securetoken.google.com/wrong':issuer,aud:settings.projectId,sub:`subject-${actor}`,email:body.email,email_verified:verified,exp:Date.parse(now())/1000+3600};
        const token='header.'+Buffer.from(JSON.stringify(claims)).toString('base64url')+'.synthetic';tokens.set(token,actor);
        return Response.json({idToken:token,localId:claims.sub,email:body.email,refreshToken:'private-refresh-token'});
      }
      assert.equal(parsed.pathname,'/v1/accounts:lookup');const actor=tokens.get(body.idToken);return Response.json({users:[{localId:`subject-${actor}`,email:identity(actor).email,emailVerified:verified,disabled:false}]});
    }
    assert.equal(parsed.origin,settings.origin);
    if(parsed.pathname==='/api/v3/commands')writes++;
    if(writes>failAfterWrites)return Response.json({error:'private remote failure'},{status:503,headers:{'X-Coliving-Trace':randomUUID()}});
    const headers=new Headers(options.headers);headers.delete('X-Coliving-Trace');
    const response=await api.fetch(new Request(url,{...options,headers}),{DB:db,APP_ORIGIN:settings.origin,APP_ENV:'staging',AUTH_PROVIDER:'firebase'});
    const responseHeaders=new Headers(response.headers);if(!missingTrace)responseHeaders.set('X-Coliving-Trace',randomUUID());
    return new Response(response.body,{status:response.status,headers:responseHeaders});
  };
  return {fetcher,model,requests,db,repository,get writes(){return writes;}};
}
const execute=(app,extra={})=>hostedJourney({settings,credentials,fetcher:app.fetcher,paceMs:0,now,...extra});

test('hosted harness defaults to read-only and rejects target/flag overrides before network access',async()=>{
  assert.deepEqual(parseHostedArguments(['--output','.private/check.json']),{mode:'preflight',paceMs:1100,output:'.private/check.json'});
  assert.equal(parseHostedArguments(['--writes','--run-id','stable-01','--output','.private/test.json']).mode,'writes');
  for(const args of [[],['--writes','--output','x'],['--origin','https://production.test','--output','x'],['--output','x','--pace-ms','2001'],['--writes','--run-id','bad space','--output','x']])assert.throws(()=>parseHostedArguments(args));
  const values=configs();assert.equal(validateHostedTarget(values.config,values.production,values.firebase).worker,HOSTED_V3_TARGET.worker);
  for(const change of [v=>v.config.name='coliving-calculator',v=>v.config.d1_databases[0].database_id=v.production.d1_databases[0].database_id,v=>v.firebase.projectId='production-auth',v=>v.firebase.appOrigin='https://production.test']){
    const current=configs();change(current);assert.throws(()=>validateHostedTarget(current.config,current.production,current.firebase));
  }
  let calls=0;const result=await hostedJourney({settings:{...settings,origin:'https://production.test'},credentials,fetcher:()=>{calls++;}});
  assert.equal(result.status,'failed');assert.equal(calls,0);
});

test('unverified emails or wrong Firebase issuer stop before any household API request',async t=>{
  for(const options of [{verified:false},{wrongIssuer:true}]){
    const app=await fixture(t,options),result=await execute(app);
    assert.equal(result.status,'failed');assert.equal(result.failure,'VERIFIED_STAGING_EMAIL_REQUIRED');
    assert.equal(app.requests.some(row=>row.origin===settings.origin),false);assert.equal(app.writes,0);
  }
});

test('genuine-auth read-mode plan exercises read privacy only and cannot modify the saved household',async t=>{
  const app=await fixture(t),result=await execute(app);
  assert.equal(result.status,'passed',result.failure);assert.equal(app.writes,0);
  assert.equal(result.counts.baseline.bills,1);assert.equal(result.counts.baseline.revision,1);
  assert.ok(result.checks.some(row=>row.id==='preflight-made-no-ledger-changes'&&row.passed));
  assert.ok(result.requests.every(row=>row.traceId&&row.startedAt&&row.endedAt));
  assert.doesNotMatch(JSON.stringify(result),/owner@example|resident@example|private-.*password|private-refresh|Bearer|idToken|synthetic-home|Synthetic baseline|12\.34/);
});

test('write harness completes real command/repository semantics with synthetic transport and retains every baseline record',async t=>{
  const app=await fixture(t),session=await app.repository.identity(identity('A'),{provider:'firebase'}),before=await app.repository.load(session),result=await execute(app,{mode:'writes',runId:'offline-01'}),after=await app.repository.load(session);
  const changes=[];for(const [name,rows]of Object.entries(before)){if(!Array.isArray(rows))continue;for(const row of rows){const current=after[name].find(item=>item.id===row.id);for(const key of new Set([...Object.keys(row),...Object.keys(current||{})]))if(JSON.stringify(row[key])!==JSON.stringify(current?.[key]))changes.push(`${name}.${key}`);}}
  assert.equal(result.status,'passed',JSON.stringify({failure:result.failure,last:result.requests.at(-1),checks:result.checks.filter(row=>!row.passed),changes,householdChanges:[...new Set([...Object.keys(before.household),...Object.keys(after.household)])].filter(key=>JSON.stringify(before.household[key])!==JSON.stringify(after.household[key]))}));
  assert.ok(result.counts.committedCommands>=30);assert.ok(result.counts.final.bills>result.counts.baseline.bills);
  for(const id of ['lost-response-no-duplicate','fixed-twenty-splits-ten','partial-confirmation-leaves-six','actual-ten-creates-four-refund','different-payers-no-debt-netting',
    'repeat-fixed-and-variable-defaults','repeat-did-not-copy-attendance','carryover-excludes-old-charges','published-snapshot-immutable','all-existing-records-preserved','payment-correction-history-retained',
    'submitted-zero-attendance-is-ready','owner-attendance-amendment-notifies-resident','dismissed-notice-retained-in-history',
    'group-month-edit-moves-all-children-preserves-funding','group-month-edit-leaves-no-old-period-child','not-due-retains-reason-without-inventing-bill',
    'before-any-repayment-retains-replacement-version','replacement-updates-existing-obligation','scheduled-correction-keeps-current-payable-until-publication',
    'next-publication-includes-reviewed-scheduled-correction','deferred-correction-activates-original-obligation-once','applied-correction-cannot-activate-again',
    'replacement-snapshot-and-applied-correction-history-retained']){
    assert.ok(result.checks.some(row=>row.id===id&&row.passed),id);
  }
  assert.ok(result.requests.some(row=>row.phase==='stale-revision-denied'&&row.status===409));
  assert.ok(result.requests.some(row=>row.phase==='sender-confirmation-denied'&&row.status===403));
  assert.ok(result.requests.some(row=>row.phase==='overpayment-denied'&&row.status===422));
  assert.ok(result.requests.some(row=>row.phase==='not-due-reason-required'&&row.status===422));
  assert.ok(result.requests.some(row=>row.phase==='published-invoice-month-locked'&&row.status===422));
  assert.equal(result.counts.lastConfirmedRevision,result.counts.final.revision);
  assert.doesNotMatch(JSON.stringify(result),/private-owner-password|private-resident-password|private-refresh|owner@example|resident@example|"shares"|"allocations"|"amountCents"/);
  assert.equal((await app.db.prepare('SELECT COUNT(*) AS n FROM bv3_command_history WHERE command_id=?').bind('STAGING-offline-01-c1').first()).n,1);
});

test('missing trace and interrupted writes fail closed while retaining successful earlier saves',async t=>{
  const absent=await fixture(t,{missingTrace:true}),failed=await execute(absent,{mode:'writes',runId:'trace'});
  assert.equal(failed.failure,'NATIVE_TRACE_HEADER_REQUIRED');assert.equal(absent.writes,0);
  const interrupted=await fixture(t,{failAfterWrites:3}),result=await execute(interrupted,{mode:'writes',runId:'interrupted'});
  assert.equal(result.failure,'UNEXPECTED_HTTP_STATUS');assert.ok(result.requests.at(-1).status===503);
  assert.equal(result.counts.lastConfirmedRevision,2);assert.equal(result.counts.committedCommands,1);
  assert.equal((await interrupted.db.prepare('SELECT COUNT(*) AS n FROM bv3_bills').first()).n,2,'baseline plus first committed test bill remain');
  assert.doesNotMatch(JSON.stringify(result),/private remote failure/);
});

test('the actual write journey reads its final complete backup above8MiB without skipping preservation checks',async t=>{
  const app=await fixture(t),original=app.fetcher;let largeBackups=0;
  const fetcher=async(url,options)=>{
    const response=await original(url,options);
    if(new URL(url).pathname!=='/api/backup'||response.status!==200)return response;
    const value=await response.json();
    if(value.state.household.revision<app.model.household.revision+48)return Response.json(value,{status:response.status,headers:response.headers});
    largeBackups++;
    return Response.json({...value,verificationPadding:'x'.repeat(8*1024*1024),endOfCompleteDocument:true},{status:response.status,headers:response.headers});
  };
  const result=await execute({...app,fetcher},{mode:'writes',runId:'large-final'});
  assert.equal(result.status,'passed',result.failure);assert.equal(largeBackups,1);
  assert.equal(result.counts.committedCommands,48);
  for(const id of ['all-existing-records-preserved','published-snapshot-immutable','replacement-snapshot-and-applied-correction-history-retained','duplicate-retry-single-financial-record','payment-correction-history-retained'])assert.ok(result.checks.some(row=>row.id===id&&row.passed),id);
});

test('actual caller retains16MiBbackup/8MiBother limits and fatalUTF8 validation',async t=>{
  for(const scenario of ['backup-over16','session-over8','auth-over8','backup-invalid-utf8']){
    const app=await fixture(t),original=app.fetcher;
    const fetcher=async(url,options)=>{
      const response=await original(url,options),path=new URL(url).pathname;
      const selected=scenario.startsWith('backup')?path==='/api/backup'&&response.status===200:scenario==='session-over8'?path==='/api/v3/session':path==='/v1/accounts:signInWithPassword';
      if(!selected)return response;
      if(scenario==='backup-invalid-utf8')return new Response(new Uint8Array([123,34,120,34,58,34,0xc3,0x28,34,125]),{status:response.status,headers:response.headers});
      const value=await response.json(),size=(scenario==='backup-over16'?16:8)*1024*1024;
      return Response.json({...value,verificationPadding:'x'.repeat(size)},{status:response.status,headers:response.headers});
    };
    const result=await execute({...app,fetcher});
    assert.equal(result.status,'failed',scenario);
    assert.equal(result.failure,scenario==='backup-invalid-utf8'?'INVALID_JSON_RESPONSE':'RESPONSE_TOO_LARGE',scenario);
    assert.equal(app.writes,0);
  }
});

test('CLI loads authorized .env only after target validation and saves private evidence without overwrite',async t=>{
  const app=await fixture(t),root=mkdtempSync(join(tmpdir(),'v3 hosted spaces '));t.after(()=>{assert.ok(root.startsWith(resolve(tmpdir())+sep));rmSync(root,{recursive:true,force:true});});
  const {config,production,firebase}=configs();mkdirSync(join(root,'.private'),{recursive:true});
  writeFileSync(join(root,'wrangler.billing-v3-staging.jsonc'),JSON.stringify(config));writeFileSync(join(root,'wrangler.billing-v3-production.jsonc'),JSON.stringify(production));
  writeFileSync(join(root,'.private/firebase.json'),JSON.stringify(firebase));
  const env={COLIVING_FIREBASE_CONFIG:'.private/firebase.json'},logs=[];let loaded=0;
  const dependencies={root,env,fetcher:app.fetcher,now,pause:async()=>{},log:value=>logs.push(value),loadEnv:path=>{
    loaded++;assert.equal(path,join(root,'.env'));Object.assign(env,{COLIVING_STAGING_OWNER_EMAIL:credentials.owner.email,COLIVING_STAGING_OWNER_PASSWORD:credentials.owner.password,
      COLIVING_STAGING_RESIDENT_EMAIL:credentials.resident.email,COLIVING_STAGING_RESIDENT_PASSWORD:credentials.resident.password});}};
  const options={mode:'preflight',paceMs:0,output:'.private/evidence.json'};
  const result=await runHostedVerification(options,dependencies);assert.equal(result.exitCode,0);assert.equal(loaded,1);
  const saved=readFileSync(join(root,'.private/evidence.json'),'utf8');assert.equal(JSON.parse(saved).mode,'preflight');
  assert.doesNotMatch(saved+logs.join(''),/private-owner-password|private-resident-password|owner@example|resident@example|private-refresh|idToken/);
  await assert.rejects(runHostedVerification(options,dependencies),/not overwritten/);assert.equal(loaded,1);
  config.d1_databases[0].database_id=production.d1_databases[0].database_id;writeFileSync(join(root,'wrangler.billing-v3-staging.jsonc'),JSON.stringify(config));
  await assert.rejects(runHostedVerification({...options,output:'.private/rejected.json'},dependencies));assert.equal(loaded,1);
});

test('100-period financial workload completes beyond the former300-request limit',async t=>{
  const app=await fixture(t,{periods:100}),result=await execute(app,{mode:'writes',runId:'limit-100'});
  assert.equal(result.status,'passed',result.failure);
  assert.equal(result.counts.requests,313);
  assert.equal(result.verification.budget.counts.requests,313);
  assert.ok(result.checks.some(row=>row.id==='all-existing-records-preserved'&&row.passed));
});

test('unsupported inventory stops before any financial command',async t=>{
  const app=await fixture(t,{periods:101}),result=await execute(app,{mode:'writes',runId:'too-many'});
  assert.equal(result.failure,'PERIOD_READ_BUDGET_EXCEEDED');assert.equal(app.writes,0);
});
