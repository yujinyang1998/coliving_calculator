import { readFileSync, openSync, writeFileSync, closeSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { validateStagingConfig } from '../deploy.js';
import { privateEvidencePath } from './capture-cloud-cpu.js';
import { safeApiPath, safeApiAction, safeTraceId } from '../../apps/api/telemetry.js';
import { apiBudget } from './hosted-budget.js';
import { superviseHostedCli, freezeHostedWorkload, hostedCheckpoint, hostedTimeout } from './hosted-runtime.js';
import { readHostedJson, fetchHosted } from './hosted-http.js';
import { diagnosticSnapshot } from './hosted-diagnostics.js';
import { repeatInvoiceComposer, composerCommand } from '../../apps/client/src/billing-v3-client.js';
import { canonicalJSON as canonical, hash } from '../migration/billing-v3-operator.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const HOSTED_V3_TARGET = Object.freeze({ origin: 'https://coliving-calculator-v3-staging.yujinyang1998.workers.dev',
  worker: 'coliving-calculator-v3-staging', projectId: 'coliving-auth-staging', databaseId: 'a715fda2-e2a5-4f2e-aa7b-ceeb8a9e1ebc' });
const authOrigin = 'https://identitytoolkit.googleapis.com';
const issuer = `https://securetoken.google.com/${HOSTED_V3_TARGET.projectId}`;
const runPattern = /^[a-zA-Z0-9-]{1,20}$/;
const usage = 'node tools/verification/billing-v3-hosted.js --output .private/verification/v3-preflight.json [--writes --run-id UNIQUE_ID] [--pace-ms 1100]. Default: read-only preflight; no ledger writes.';
const clone = value => structuredClone(value);
const shiftDay = (day, amount) => new Date(Date.parse(`${day}T00:00:00Z`) + amount * 86400000).toISOString().slice(0,10);
const shiftMonth = (month, amount) => new Date(Date.UTC(Number(month.slice(0,4)), Number(month.slice(5))-1+amount,1)).toISOString().slice(0,7);
class JourneyFailure extends Error { constructor(code) { super(code); this.code = code; } }
const stop = code => { throw new JourneyFailure(code); };

export function parseHostedArguments(args) {
  const result = { mode: 'preflight', paceMs: 1100 }, seen = new Set();
  if (args.length === 1 && args[0] === '--help') return { help: true };
  for (let n=0;n<args.length;n++) {
    const key=args[n]; if(seen.has(key)) throw new Error(usage); seen.add(key);
    if(key==='--writes') { result.mode='writes'; continue; }
    if(!['--output','--run-id','--pace-ms'].includes(key) || !args[n+1] || args[n+1].startsWith('--')) throw new Error(usage);
    const value=args[++n]; if(key==='--output') result.output=value;
    if(key==='--run-id') result.runId=value;
    if(key==='--pace-ms') result.paceMs=/^\d+$/.test(value)?Number(value):NaN;
  }
  if(!result.output || !Number.isInteger(result.paceMs) || result.paceMs<0 || result.paceMs>2000
    || result.mode==='writes' && !runPattern.test(result.runId||'') || result.runId!==undefined && !runPattern.test(result.runId)) throw new Error(usage);
  return result;
}

export function validateHostedTarget(config, production, firebase, env={}) {
  if(firebase?.projectId!==HOSTED_V3_TARGET.projectId || firebase.appOrigin!==HOSTED_V3_TARGET.origin
    || firebase.authDomain!==`${HOSTED_V3_TARGET.projectId}.firebaseapp.com` || !/^1:\d+:web:[a-zA-Z0-9]+$/.test(firebase.appId||'')) stop('PINNED_FIREBASE_TARGET_REQUIRED');
  let target;
  try { target=validateStagingConfig({...config,vars:{...config.vars,FIREBASE_API_KEY:firebase.apiKey}},production,env); }
  catch { stop('PINNED_STAGING_TARGET_REQUIRED'); }
  if(target.worker!==HOSTED_V3_TARGET.worker || target.origin!==HOSTED_V3_TARGET.origin || target.databaseId!==HOSTED_V3_TARGET.databaseId) stop('PINNED_STAGING_TARGET_REQUIRED');
  return { ...HOSTED_V3_TARGET, apiKey:firebase.apiKey };
}

async function boundedJson(response, maxBytes = 8 * 1024 * 1024) {
  try { return await readHostedJson(response, { maxBytes }); }
  catch (error) { if (['EMPTY_RESPONSE', 'RESPONSE_TOO_LARGE', 'INVALID_JSON_RESPONSE'].includes(error.code)) stop(error.code); throw error; }
}

/** Official Firebase REST password sign-in and current-account lookup only:
 * https://firebase.google.com/docs/reference/rest/auth#section-sign-in-email-password
 * Tokens and refresh responses are never saved or returned in evidence. */
async function signIn(role, credentials, settings, fetcher, now) {
  const credential=credentials[role];
  if(!credential || typeof credential.email!=='string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(credential.email)
    || typeof credential.password!=='string' || !credential.password || credential.password.length>10000) stop('STAGING_CREDENTIALS_REQUIRED');
  async function auth(action,body) {
    let response;
    try { response=await fetchHosted(fetcher, `${authOrigin}/v1/accounts:${action}?key=${encodeURIComponent(settings.apiKey)}`,{
      method:'POST',redirect:'manual',credentials:'omit',signal:AbortSignal.timeout(hostedTimeout(15000)),headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}, 15000,
      { role, operation: action === 'lookup' ? 'firebase-account-lookup' : 'firebase-password-sign-in' }); }
    catch { stop('FIREBASE_SIGN_IN_UNAVAILABLE'); }
    if(response.status!==200){void response.body?.cancel().catch(() => {});stop('FIREBASE_SIGN_IN_REJECTED');}
    return boundedJson(response);
  }
  const signed=await auth('signInWithPassword',{email:credential.email,password:credential.password,returnSecureToken:true});
  let claims;
  try { claims=JSON.parse(Buffer.from(signed.idToken.split('.')[1],'base64url').toString('utf8')); } catch { stop('INVALID_FIREBASE_RESPONSE'); }
  if(claims.iss!==issuer || claims.aud!==settings.projectId || claims.sub!==signed.localId
    || claims.email_verified!==true || String(claims.email).toLowerCase()!==credential.email.toLowerCase()
    || !Number.isSafeInteger(claims.exp) || claims.exp*1000<Date.parse(now())+15*60000) stop('VERIFIED_STAGING_EMAIL_REQUIRED');
  const account=await auth('lookup',{idToken:signed.idToken});
  if(account.users?.length!==1 || account.users[0].localId!==claims.sub || account.users[0].emailVerified!==true
    || account.users[0].disabled===true || String(account.users[0].email).toLowerCase()!==credential.email.toLowerCase()) stop('VERIFIED_STAGING_EMAIL_REQUIRED');
  return { token:signed.idToken, subject:claims.sub };
}

function testWindow(state, ownerId, residentId, today) {
  const periods=[...state.billingPeriods].sort((a,b)=>a.start.localeCompare(b.start));
  if(!periods.length || !/^\d{4}-\d{2}-\d{2}$/.test(periods[0].start)) stop('SAVED_BASELINE_REQUIRED');
  const earliest=periods[0].start.slice(0,7), months=[shiftMonth(earliest,-2),shiftMonth(earliest,-1)];
  const people=[ownerId,residentId].map(id=>state.members.find(row=>row.id===id));
  const dates=[today,...people.map(row=>row.tenancyStart),...state.bills.map(row=>row.end),...state.attendance.filter(row=>row.mode==='calendar').map(row=>row.date)].filter(Boolean).sort();
  const start=shiftDay(dates.at(-1),1),end=shiftDay(start,2),repeatStart=shiftDay(start,4),repeatEnd=shiftDay(start,6);
  if(people.some(row=>row.tenancyEnd && row.tenancyEnd<repeatEnd)) stop('NO_UNUSED_TENANCY_TEST_WINDOW');
  return {months,start,end,repeatStart,repeatEnd,paidOn:today};
}

function baselinePreserved(before,after) {
  for(const [collection,rows] of Object.entries(before)) {
    if(!Array.isArray(rows))continue;
    const current=new Map(after[collection].map(row=>[row.id,row]));
    for(const row of rows) {
      let next=current.get(row.id),previous=row;
      // Prepending isolated test periods changes display ordering only.
      if(collection==='billingPeriods'){previous={...previous};next=next&&{...next};delete previous.order;if(next)delete next.order;}
      if(canonical(previous)!==canonical(next))return false;
    }
  }
  const original={...before.household},current={...after.household};
  delete original.revision;delete current.revision;
  const presets=original.entryPresets||[];delete original.entryPresets;delete current.entryPresets;
  return canonical(original)===canonical(current) && presets.every(row=>canonical(row)===canonical(after.household.entryPresets?.find(next=>next.id===row.id)));
}

/** Explicit, bounded API verification; no browser/session forgery, background
 * traffic, automatic reset or cleanup. Failure retains every committed test row. */
export async function hostedJourney({mode='preflight',runId,settings,credentials,paceMs=1100,fetcher=globalThis.fetch,
  now=()=>new Date().toISOString(),pause=delay,onProgress=()=>{}}={}) {
  const report={formatVersion:1,kind:'billing-v3-genuine-auth-api',environment:'staging',mode,startedAt:now(),status:'running',checks:[],requests:[],counts:{},
    scope:'API verification only. Browser/device usability, native CPU and quota acceptance remain separate.'};
  let lastRequest=0,revision,householdId,baseline,requestLimit=313;
  function check(condition,id){report.checks.push({id,passed:!!condition});if(!condition)stop(id);}
  try {
    if(!['preflight','writes'].includes(mode) || mode==='writes'&&!runPattern.test(runId||'') || !Number.isInteger(paceMs)||paceMs<0||paceMs>2000)stop('INVALID_JOURNEY_OPTIONS');
    if(settings?.origin!==HOSTED_V3_TARGET.origin || settings.worker!==HOSTED_V3_TARGET.worker || settings.projectId!==HOSTED_V3_TARGET.projectId
      || settings.databaseId!==HOSTED_V3_TARGET.databaseId || !/^[A-Za-z0-9_-]{20,128}$/.test(settings.apiKey||''))stop('PINNED_STAGING_TARGET_REQUIRED');
    if(credentials?.owner?.email?.toLowerCase()===credentials?.resident?.email?.toLowerCase())stop('DISTINCT_TEST_IDENTITIES_REQUIRED');
    const contexts={owner:await signIn('owner',credentials,settings,fetcher,now),resident:await signIn('resident',credentials,settings,fetcher,now)};
    check(contexts.owner.subject!==contexts.resident.subject,'independent-firebase-identities');
    async function request(role,path,{body,expected=200,discard=false,phase='read'}={}) {
      if(!path.startsWith('/api/') || path.startsWith('//') || new URL(path,settings.origin).origin!==settings.origin)stop('FORBIDDEN_REQUEST_TARGET');
      if(report.requests.length>=requestLimit)stop('REQUEST_BUDGET_EXCEEDED');
      if(lastRequest && paceMs)await pause(paceMs);lastRequest++;
      const context=contexts[role],method=body?'POST':'GET',entry={phase,startedAt:now(),method,path:safeApiPath(new URL(path,settings.origin).pathname),
        action:body?safeApiAction(body.type)||'read':path==='/api/backup'?'backup':'read',expectedStatus:expected};
      report.requests.push(entry);
      hostedCheckpoint('api-request', { completed: report.requests.length - 1, total: requestLimit });
      let response;
      try{response=await fetchHosted(fetcher, settings.origin+path,{method,redirect:'manual',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(hostedTimeout(15000)),
        headers:{'X-Coliving-Request':'1','X-Coliving-Trace':randomUUID(),Origin:settings.origin,...(context?{Authorization:`Bearer ${context.token}`}:{}) ,
          ...(body?{'Content-Type':'application/json','X-Coliving-Actor':context.actor}:{})},...(body?{body:JSON.stringify(body)}:{})}, 15000,
        { role: role || 'unknown', operation: body ? 'staging-api-command' : path === '/api/backup' ? 'owner-backup' : 'staging-api-read' });}
      catch(error){entry.endedAt=now();entry.status=0;entry.failureCode=/^(?:HTTP|HOSTED)_[A-Z_]+$/.test(error.code||'')?error.code:'HTTP_FETCH_FAILED';stop('API_REQUEST_UNAVAILABLE');}
      entry.endedAt=now();entry.status=response.status;entry.traceId=safeTraceId(response.headers.get('X-Coliving-Trace'))||null;
      if(response.status!==expected){void response.body?.cancel().catch(() => {});stop('UNEXPECTED_HTTP_STATUS');}
      if(!entry.traceId){void response.body?.cancel().catch(() => {});stop('NATIVE_TRACE_HEADER_REQUIRED');}
      if(discard){void response.body?.cancel().catch(() => {});return null;}
      const value=await boundedJson(response,method==='GET'&&path==='/api/backup'?16*1024*1024:8*1024*1024);
      if(expected===200 && path!=='/api/backup') {
        check(value.apiVersion===3&&value.environment==='staging'&&Number.isSafeInteger(value.household?.revision),'staging-envelope');
        if(context.actor)check(value.actor===context.actor&&value.household.id===householdId,'session-identity-stable');
      }
      return value;
    }
    const owner=await request('owner','/api/v3/session'),resident=await request('resident','/api/v3/session');
    householdId=owner.household.id;revision=owner.household.revision;contexts.owner.actor=owner.actor;contexts.resident.actor=resident.actor;
    check(owner.actor===owner.household.primaryOwnerId&&owner.members.some(row=>row.id===owner.actor&&row.active!==false),'approved-primary-owner');
    check(resident.household.id===householdId&&resident.household.revision===revision&&resident.actor!==owner.actor
      &&resident.members.some(row=>row.id===resident.actor&&row.role==='resident'&&row.active!==false&&row.current!==false),'approved-resident-same-household');
    check(owner.household.writesPaused===false,'saving-not-paused');
    await request(null,'/api/v3/session',{expected:401,phase:'anonymous-protection'});
    await request('resident','/api/backup',{expected:403,phase:'resident-backup-denied'});
    const saved=await request('owner','/api/backup');
    check(saved.formatVersion===3&&saved.source==='shared-d1'&&saved.state?.modelVersion===3&&saved.state.household.id===householdId,'current-d1-baseline');baseline=saved.state;
    check(baseline.household.revision===revision,'baseline-revision-consistent');
    const index=await request('owner','/api/v3/periods'),residentIndex=await request('resident','/api/v3/periods');
    check(canonical(index.data.billingPeriods)===canonical(residentIndex.data.billingPeriods),'shared-period-index');
    if(index.data.billingPeriods.length<1 || index.data.billingPeriods.length>100)stop('PERIOD_READ_BUDGET_EXCEEDED');
    const budget=apiBudget({ periods:index.data.billingPeriods.length, mode, paceMs, completedRequests:report.requests.length, firebaseRequests:0 });
    requestLimit=budget.counts.requests;report.verification={budget};freezeHostedWorkload(budget);
    for(const period of index.data.billingPeriods) {
      const path=`/api/v3/period?periodId=${encodeURIComponent(period.id)}`,a=await request('owner',path),b=await request('resident',path);
      check(canonical(a.data.calculations)===canonical(b.data.calculations)&&canonical(a.data.historicalBreakdown)===canonical(b.data.historicalBreakdown),'resident-charge-transparency');
      check(b.data.attendance.every(row=>row.memberId===resident.actor)&&!JSON.stringify(b.data).includes('"sourceInput"')&&!JSON.stringify(b.data).includes('"sourceEvidence"'),'resident-input-privacy');
    }
    await request('owner','/api/v3/notifications');await request('resident','/api/v3/notifications');
    await request('owner','/api/v3/balances');await request('resident','/api/v3/balances');
    const first=index.data.billingPeriods[0];
    await request('resident',`/api/v3/attendance?memberId=${encodeURIComponent(owner.actor)}&start=${first.start}&end=${first.end}`,{expected:403,phase:'other-attendance-denied'});
    check(hash((await request('owner','/api/backup')).state)===hash(baseline),'preflight-made-no-ledger-changes');
    report.counts.baseline={revision,periods:baseline.billingPeriods.length,bills:baseline.bills.length,invoices:baseline.invoices.length,
      attendance:baseline.attendance.length,payments:baseline.payments.length,settlements:baseline.settlements.length,receipts:baseline.commandHistory.length};
    report.baselineSha256=hash(baseline);onProgress('Read-only genuine-auth preflight passed.');
    if(mode==='preflight'){report.status='passed';return report;}

    const prefix=`STAGING-${runId}`,ids=label=>`${prefix}-${label}`,window=testWindow(baseline,owner.actor,resident.actor,now().slice(0,10));
    check(!Object.values(baseline).some(rows=>Array.isArray(rows)&&rows.some(row=>String(row.id).startsWith(prefix))),'fresh-test-run-no-overwrite');
    const periodId=month=>`month-${month}`,participants=[owner.actor,resident.actor],reference=`STAGING TEST LEDGER ${runId}; no money transferred`;
    let commandNumber=0;
    const prepare=(type,fields={},expectedRevision=revision)=>({householdId,commandId:ids(`c${++commandNumber}`),expectedRevision,type,...clone(fields)});
    async function commit(role,type,fields={},options={}) {
      const command=options.command||prepare(type,fields),expected=options.expected||200;
      const value=await request(role,'/api/v3/commands',{body:command,expected,discard:options.discard,phase:options.phase||type});
      if(expected!==200||options.discard)return {command,value};
      check(value.receipt?.id===command.commandId&&value.receipt.revision>command.expectedRevision&&value.receipt.revision<=value.household.revision,'verified-save-receipt');
      revision=value.household.revision;report.counts.lastConfirmedRevision=revision;
      report.counts.committedCommands=revision-baseline.household.revision;
      return {command,value,result:value.data.result};
    }
    const invoice=(label,bills,payerId=owner.actor,month=window.months[0])=>({id:ids(label),billingMonth:month,paidOn:window.paidOn,payerId,reference,
      bills:bills.map(([name,category,amount,method])=>({id:ids(name),category,amount,method,taxBasis:'inclusive',start:window.start,end:window.end,participantIds:participants}))});
    const fixed=prepare('createInvoice',{invoice:invoice('fixed-invoice',[['fixed','internet','20.00','equal-people']])});
    await commit('owner',null,{}, {command:fixed,discard:true,phase:'lost-success-response'});
    const recovered=await commit('owner',null,{}, {command:fixed,phase:'exact-retry-after-lost-response'});
    const retried=await commit('owner',null,{}, {command:fixed,phase:'duplicate-retry'});
    check(canonical(recovered.result)===canonical(retried.result)&&recovered.value.receipt.revision===retried.value.receipt.revision,'lost-response-no-duplicate');
    const stale=prepare('updateBill',{billId:ids('fixed'),patch:{amount:'20.00'}});
    await commit('owner','createInvoice',{invoice:invoice('correction-invoice',[['correction','internet','20.00','equal-people']])});
    await commit('owner',null,{}, {command:stale,expected:409,phase:'stale-revision-denied'});
    await commit('owner',null,{}, {command:{...fixed,invoice:{...fixed.invoice,reference:'Changed retry'}},expected:409,phase:'changed-retry-denied'});
    const group=invoice('group-invoice',[['water','water','30.00','person-days'],['group-fixed','gas','6.00','equal-people']]);
    group.entryPreset={id:ids('preset'),rows:group.bills.map((bill,index)=>({id:ids(`row${index}`),billId:bill.id,fixedAmount:index===1}))};
    await commit('owner','createInvoice',{invoice:group});
    const groupedBefore=(await request('owner',`/api/v3/period?periodId=${periodId(window.months[0])}`)).data;
    const groupedFunding=groupedBefore.payments.filter(row=>group.bills.some(bill=>bill.id===row.billId));
    await commit('owner','changeInvoiceMonth',{invoiceId:group.id,billingMonth:window.months[1]});
    const moved=(await request('owner',`/api/v3/period?invoiceId=${group.id}`)).data;
    check(moved.period.id===periodId(window.months[1])&&group.bills.every(bill=>moved.bills.some(row=>row.id===bill.id&&row.periodId===moved.period.id))
      &&canonical(moved.payments.filter(row=>group.bills.some(bill=>bill.id===row.billId)))===canonical(groupedFunding),'group-month-edit-moves-all-children-preserves-funding');
    check(!(await request('owner',`/api/v3/period?periodId=${periodId(window.months[0])}`)).data.bills.some(row=>group.bills.some(bill=>bill.id===row.id)),'group-month-edit-leaves-no-old-period-child');
    await commit('owner','changeInvoiceMonth',{invoiceId:group.id,billingMonth:window.months[0]});
    await commit('owner','createInvoice',{invoice:invoice('replacement-invoice',[['replacement','internet','20.00','equal-people']])});
    await commit('owner','createInvoice',{invoice:invoice('other-payer-invoice',[['other-payer','internet','8.00','equal-people']],resident.actor)});
    await commit('owner','setPeriodChecklist',{periodId:periodId(window.months[0]),categories:['internet','water','gas','refuse'],reason:reference});
    let period=await request('owner',`/api/v3/period?periodId=${periodId(window.months[0])}`);
    const notDueItem=period.data.period.checklist.find(row=>row.category==='refuse');
    check(notDueItem?.status==='missing','not-due-starts-as-missing');
    await commit('owner','resolveChecklist',{periodId:period.data.period.id,itemId:notDueItem.id,status:'not-due',reason:''},{expected:422,phase:'not-due-reason-required'});
    await commit('owner','resolveChecklist',{periodId:period.data.period.id,itemId:notDueItem.id,status:'not-due',reason:reference});
    const notDueSaved=(await request('owner',`/api/v3/period?periodId=${period.data.period.id}`)).data;
    check(notDueSaved.period.checklist.some(row=>row.id===notDueItem.id&&row.status==='not-due'&&row.reason===reference&&row.billIds.length===0)
      &&!notDueSaved.bills.some(row=>row.category==='refuse'),'not-due-retains-reason-without-inventing-bill');
    check(period.data.calculations.find(row=>row.billId===ids('fixed'))?.shares?.[resident.actor]===1000
      &&period.data.calculations.find(row=>row.billId===ids('water'))?.error,'fixed-ready-attendance-bill-incomplete');
    const funding=period.data.payments.find(row=>row.billId===ids('fixed')&&row.status==='confirmed');
    await commit('owner','reverseProviderPayment',{paymentId:funding.id,reason:reference});
    await commit('owner','recordProviderPayment',{billId:ids('fixed'),payerId:owner.actor,paidOn:window.paidOn,reference});
    await commit('owner','confirmAttendance',{memberId:owner.actor,start:window.start,end:window.end,absentDates:[]});
    await commit('resident','confirmAttendance',{memberId:resident.actor,start:window.start,end:window.end,absentDates:[window.start,shiftDay(window.start,1),window.end]});
    period=await request('owner',`/api/v3/period?periodId=${periodId(window.months[0])}`);
    check(period.data.calculations.find(row=>row.billId===ids('water'))?.shares?.[resident.actor]===0,'submitted-zero-attendance-is-ready');
    await commit('resident','confirmAttendance',{memberId:resident.actor,start:window.start,end:window.end,absentDates:[window.end]});
    await commit('owner','confirmAttendance',{memberId:resident.actor,start:window.start,end:window.end,absentDates:[window.end]},{expected:422,phase:'owner-attendance-reason-required'});
    await commit('owner','confirmAttendance',{memberId:resident.actor,start:window.start,end:window.end,absentDates:[shiftDay(window.start,1),window.end],reason:reference});
    await commit('owner','confirmAttendance',{memberId:resident.actor,start:window.start,end:window.end,absentDates:[window.end],reason:reference});
    const residentNotices=(await request('resident','/api/v3/notifications')).data.notifications;
    const attendanceNotice=residentNotices.find(row=>row.type==='attendance-amended'&&row.id.startsWith(`notice-${prefix}-`));
    check(!!attendanceNotice&&attendanceNotice.status==='active','owner-attendance-amendment-notifies-resident');
    await commit('resident','dismissNotification',{notificationId:attendanceNotice.id});
    check((await request('resident','/api/v3/notifications')).data.notifications.some(row=>row.id===attendanceNotice.id&&row.status==='dismissed'),'dismissed-notice-retained-in-history');
    async function preview(fields){return (await request('owner','/api/v3/preview',{body:{householdId,...fields},phase:'allocation-preview'})).data.review;}
    let review=await preview({throughPeriodId:periodId(window.months[0])});check(review.blockers.length===0,'reviewed-period-ready');
    const publication=await commit('owner','publishSettlement',{review}),originalSettlementId=publication.result.settlementId;
    let currentSettlementId=originalSettlementId;
    const publishedBackup=(await request('owner','/api/backup')).state,originalSnapshot=hash(publishedBackup.settlements.find(row=>row.id===originalSettlementId).snapshot);
    await commit('owner','changeInvoiceMonth',{invoiceId:group.id,billingMonth:window.months[1]},{expected:422,phase:'published-invoice-month-locked'});
    await commit('owner','updateBill',{billId:ids('replacement'),patch:{amount:'12.00'},reason:reference});
    const replacementFunding=publishedBackup.payments.find(row=>row.billId===ids('replacement')&&row.status==='confirmed');
    await commit('owner','correctProviderPayment',{paymentId:replacementFunding.id,payerId:owner.actor,paidOn:window.paidOn,reference,reason:reference});
    review=await preview({settlementId:currentSettlementId});check(review.blockers.length===0,'before-repayment-replacement-ready');
    const replaced=await commit('owner','publishSettlement',{review,reason:reference});currentSettlementId=replaced.result.settlementId;
    const replacedState=(await request('owner','/api/backup')).state,replacementSnapshot=hash(replacedState.settlements.find(row=>row.id===currentSettlementId).snapshot);
    check(replaced.result.kind==='amendment'&&replacedState.settlements.find(row=>row.id===originalSettlementId).status==='superseded'
      &&replacedState.settlements.find(row=>row.id===currentSettlementId).supersedesId===originalSettlementId
      &&hash(replacedState.settlements.find(row=>row.id===originalSettlementId).snapshot)===originalSnapshot,'before-any-repayment-retains-replacement-version');
    const replacementSettlementId=currentSettlementId;
    onProgress('Grouped month edits, Not due and before-repayment replacement checks passed.');
    async function balances(role='resident'){return (await request(role,'/api/v3/balances')).data;}
    const debtFor=async billId=>(await balances()).obligations.find(row=>row.billId===billId&&row.kind==='charge'&&row.fromId===resident.actor);
    const fixedDebt=await debtFor(ids('fixed')),correctionDebt=await debtFor(ids('correction')),groupDebt=await debtFor(ids('group-fixed'));
    const replacementDebt=await debtFor(ids('replacement'));check(replacementDebt?.remainingCents===600,'replacement-updates-existing-obligation');
    check(fixedDebt?.remainingCents===1000&&correctionDebt?.remainingCents===1000,'fixed-twenty-splits-ten');
    check((await balances('owner')).obligations.some(row=>row.billId===ids('other-payer')&&row.fromId===owner.actor&&row.toId===resident.actor&&row.remainingCents===400),'different-payers-no-debt-netting');
    const transferFields=(allocations,toId=owner.actor)=>({toId,paidOn:window.paidOn,reference,amountCents:allocations.reduce((sum,row)=>sum+row.amountCents,0),allocations});
    const partial=await commit('resident','recordTransfer',transferFields([{obligationId:fixedDebt.id,amountCents:400}]));
    check((await debtFor(ids('fixed'))).remainingCents===1000,'partial-pending-does-not-reduce-debt');
    await commit('resident','confirmTransfer',{paymentId:partial.result.paymentId},{expected:403,phase:'sender-confirmation-denied'});
    await commit('owner','recordTransfer',{...transferFields([{obligationId:fixedDebt.id,amountCents:100}]),fromId:resident.actor},{expected:403,phase:'owner-cannot-record-as-another-sender'});
    await commit('owner','recordHistoricalTransfer',{...transferFields([{obligationId:fixedDebt.id,amountCents:100}]),fromId:resident.actor,reason:reference},{expected:403,phase:'ordinary-owner-reconciliation-denied'});
    await commit('resident','recordTransfer',transferFields([{obligationId:fixedDebt.id,amountCents:1001}]),{expected:422,phase:'overpayment-denied'});
    await commit('owner','confirmTransfer',{paymentId:partial.result.paymentId});check((await debtFor(ids('fixed'))).remainingCents===600,'partial-confirmation-leaves-six');
    await commit('owner','reverseTransfer',{paymentId:partial.result.paymentId,reason:reference});check((await debtFor(ids('fixed'))).remainingCents===1000,'reversal-restores-ten');
    const multi=await commit('resident','recordTransfer',transferFields([{obligationId:fixedDebt.id,amountCents:100},{obligationId:groupDebt.id,amountCents:100}]));
    await commit('owner','confirmTransfer',{paymentId:multi.result.paymentId});check((await debtFor(ids('fixed'))).remainingCents===900&&(await debtFor(ids('group-fixed'))).remainingCents===200,'multi-invoice-partial-allocation');
    await commit('owner','reverseTransfer',{paymentId:multi.result.paymentId,reason:reference});
    const pending=await commit('resident','recordTransfer',transferFields([{obligationId:correctionDebt.id,amountCents:1000}]));
    await commit('owner','updateBill',{billId:ids('correction'),patch:{amount:'12.00'},reason:reference});
    period=await request('owner',`/api/v3/period?periodId=${periodId(window.months[0])}`);
    const oldFunding=period.data.payments.find(row=>row.billId===ids('correction')&&row.status==='confirmed');
    await commit('owner','correctProviderPayment',{paymentId:oldFunding.id,payerId:owner.actor,paidOn:window.paidOn,reference,reason:reference});
    review=await preview({settlementId:currentSettlementId});check(review.blockers.length===0,'corrected-allocation-ready');
    const corrected=await commit('owner','publishSettlement',{review,reason:reference,timing:'immediate'});currentSettlementId=corrected.result.settlementId;
    check((await debtFor(ids('correction'))).remainingCents===600,'correction-published-while-transfer-pending');
    await commit('owner','confirmTransfer',{paymentId:pending.result.paymentId});
    const refund=(await balances('owner')).obligations.find(row=>row.rootId===correctionDebt.id&&row.kind==='refund');
    check(refund?.remainingCents===400&&refund.fromId===owner.actor&&refund.toId===resident.actor,'actual-ten-creates-four-refund');
    const paidRefund=await commit('owner','recordTransfer',transferFields([{obligationId:refund.id,amountCents:400}],resident.actor));
    await commit('owner','confirmTransfer',{paymentId:paidRefund.result.paymentId},{expected:403,phase:'refund-sender-confirmation-denied'});
    await commit('resident','confirmTransfer',{paymentId:paidRefund.result.paymentId});
    check(!(await balances('owner')).obligations.some(row=>row.id===refund.id),'refund-confirmation-clears-only-refund');
    await commit('resident','reverseTransfer',{paymentId:paidRefund.result.paymentId,reason:reference});
    check((await balances('owner')).obligations.find(row=>row.id===refund.id)?.remainingCents===400,'refund-reversal-retained');
    await commit('owner','reverseTransfer',{paymentId:pending.result.paymentId,reason:reference});
    check((await debtFor(ids('correction'))).remainingCents===600,'source-reversal-no-duplicate-credit');
    const cancelled=await commit('resident','recordTransfer',transferFields([{obligationId:fixedDebt.id,amountCents:100}]));
    await commit('resident','cancelTransfer',{paymentId:cancelled.result.paymentId});
    const rejected=await commit('resident','recordTransfer',transferFields([{obligationId:fixedDebt.id,amountCents:100}]));
    await commit('owner','rejectTransfer',{paymentId:rejected.result.paymentId,reason:reference});
    onProgress('Ordinary payments, corrections, refunds and retained-history checks passed.');

    await commit('owner','updateBill',{billId:ids('replacement'),patch:{amount:'10.00'},reason:reference});
    const deferredPeriod=(await request('owner',`/api/v3/period?periodId=${periodId(window.months[0])}`)).data;
    const deferredFunding=deferredPeriod.payments.find(row=>row.billId===ids('replacement')&&row.status==='confirmed');
    await commit('owner','correctProviderPayment',{paymentId:deferredFunding.id,payerId:owner.actor,paidOn:window.paidOn,reference,reason:reference});
    review=await preview({settlementId:currentSettlementId});check(review.blockers.length===0,'deferred-correction-ready');
    const scheduled=await commit('owner','publishSettlement',{review,reason:reference,timing:'next-settlement'});
    check(scheduled.result.kind==='correction'&&scheduled.result.timing==='next-settlement'
      &&(await debtFor(ids('replacement'))).remainingCents===600,'scheduled-correction-keeps-current-payable-until-publication');
    const scheduledId=scheduled.result.settlementId;

    period=await request('owner',`/api/v3/period?periodId=${periodId(window.months[0])}`);
    let made=0;const repeated=repeatInvoiceComposer({invoice:period.data.invoices.find(row=>row.id===group.id),bills:period.data.bills,presets:period.household.entryPresets,
      actor:owner.actor,members:period.members,periods:[period.data.period],makeId:kind=>ids(`repeat-${kind}-${++made}`)});
    check(repeated.rows[0].amount===''&&repeated.rows[1].amount==='6.00','repeat-fixed-and-variable-defaults');
    repeated.rosterReviewRequired=false;repeated.paidOn=window.paidOn;repeated.reference=reference;
    repeated.rows.forEach((row,index)=>{if(!index)row.amount='30.00';row.details={...row.details,start:window.repeatStart,end:window.repeatEnd,participantIds:participants};});
    const repeatCommand=composerCommand(repeated);repeatCommand.invoice.bills.forEach(row=>row.method=row.category==='water'?'person-days':'equal-people');
    await commit('owner',repeatCommand.type,{invoice:repeatCommand.invoice});
    await commit('owner','setPeriodChecklist',{periodId:periodId(window.months[1]),categories:['water','gas'],reason:reference});
    review=await preview({throughPeriodId:periodId(window.months[1])});check(review.blockers.some(row=>/Attendance/.test(row.message)),'repeat-did-not-copy-attendance');
    await commit('owner','confirmAttendance',{memberId:owner.actor,start:window.repeatStart,end:window.repeatEnd,absentDates:[]});
    await commit('resident','confirmAttendance',{memberId:resident.actor,start:window.repeatStart,end:window.repeatEnd,absentDates:[window.repeatEnd]});
    review=await preview({throughPeriodId:periodId(window.months[1])});check(review.blockers.length===0,'repeat-period-ready');
    check(!review.billIds.some(id=>[fixedDebt.billId,correctionDebt.billId,groupDebt.billId].includes(id)),'carryover-excludes-old-charges');
    check(review.scheduledIds.includes(scheduledId),'next-publication-includes-reviewed-scheduled-correction');
    await commit('owner','publishSettlement',{review});
    const activatedDebt=await debtFor(ids('replacement'));
    check(activatedDebt.id===replacementDebt.id&&activatedDebt.remainingCents===500,'deferred-correction-activates-original-obligation-once');
    const afterActivation=await preview({throughPeriodId:periodId(window.months[1])});
    check(!afterActivation.scheduledIds.includes(scheduledId)&&afterActivation.blockers.some(row=>/No new charges/.test(row.message)),'applied-correction-cannot-activate-again');
    const refreshedOwner=await request('owner','/api/v3/session'),refreshedResident=await request('resident','/api/v3/session');
    check(refreshedOwner.household.revision===revision&&refreshedResident.household.revision===revision,'independent-sessions-see-saved-revision');
    const end=(await request('owner','/api/backup')).state;
    check(baselinePreserved(baseline,end),'all-existing-records-preserved');
    check(hash(end.settlements.find(row=>row.id===originalSettlementId).snapshot)===originalSnapshot,'published-snapshot-immutable');
    check(hash(end.settlements.find(row=>row.id===replacementSettlementId).snapshot)===replacementSnapshot
      &&end.settlements.find(row=>row.id===scheduledId).status==='applied','replacement-snapshot-and-applied-correction-history-retained');
    check(end.bills.filter(row=>row.id===ids('fixed')).length===1&&end.commandHistory.filter(row=>row.commandId===fixed.commandId).length===1,'duplicate-retry-single-financial-record');
    check(end.payments.find(row=>row.id===partial.result.paymentId).history.length===3,'payment-correction-history-retained');
    report.counts.final={revision:end.household.revision,periods:end.billingPeriods.length,bills:end.bills.length,invoices:end.invoices.length,
      attendance:end.attendance.length,payments:end.payments.length,settlements:end.settlements.length,receipts:end.commandHistory.length};
    report.counts.committedCommands=end.household.revision-baseline.household.revision;
    report.retainedTestRun=runId;report.status='passed';return report;
  } catch(error) { report.status='failed';report.failure=error instanceof JourneyFailure?error.code:'UNEXPECTED_LOCAL_FAILURE';return report; }
  finally { report.diagnostics=diagnosticSnapshot();report.endedAt=now();report.counts.requests=report.requests.length;report.counts.checks=report.checks.length;report.counts.passedChecks=report.checks.filter(row=>row.passed).length; }
}

export async function runHostedVerification(options,{root=ROOT,env=process.env,loadEnv=process.loadEnvFile,readText=path=>readFileSync(path,'utf8'),fetcher=globalThis.fetch,log=console.log,pause,now}={}) {
  let config,production,firebase;
  try { config=JSON.parse(readText(resolve(root,'wrangler.billing-v3-staging.jsonc')));production=JSON.parse(readText(resolve(root,'wrangler.billing-v3-production.jsonc')));
    firebase=JSON.parse(readText(resolve(root,env.COLIVING_FIREBASE_CONFIG||'.private/firebase/firebase-staging.json'))); }
  catch { throw new Error('Read the reviewed v3 staging, production and private Firebase configurations first. No contents were printed.'); }
  const settings=validateHostedTarget(config,production,firebase,env);
  const output=privateEvidencePath(root,options.output);let descriptor;
  try { descriptor=openSync(output,'wx',0o600); } catch { throw new Error('Choose a new private evidence file; existing evidence was not overwritten.'); }
  let report;
  try {
    try { loadEnv(resolve(root,'.env')); } catch { throw new Error('Provide the authorized staging test credentials in this repository’s ignored .env file.'); }
    const credentials={owner:{email:env.COLIVING_STAGING_OWNER_EMAIL,password:env.COLIVING_STAGING_OWNER_PASSWORD},resident:{email:env.COLIVING_STAGING_RESIDENT_EMAIL,password:env.COLIVING_STAGING_RESIDENT_PASSWORD}};
    report=await hostedJourney({...options,settings,credentials,fetcher,pause,now,onProgress:log});
    writeFileSync(descriptor,JSON.stringify(report,null,2)+'\n');
  } finally {closeSync(descriptor);}
  log(`V3 ${options.mode||'preflight'}: ${report.status}; ${report.counts.passedChecks}/${report.counts.checks} checks, ${report.counts.requests} requests. ${report.status==='failed'?'Stopped safely; committed staging records remain.':''}`);
  return {report,exitCode:report.status==='passed'?0:1};
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {const options=parseHostedArguments(process.argv.slice(2));if(options.help)console.log(usage);else process.exitCode=(await superviseHostedCli({name:'billing-v3-api',root:ROOT,output:options.output},()=>runHostedVerification(options))).exitCode;}
  catch(error){console.error(`Hosted v3 verification stopped: ${error instanceof JourneyFailure?error.code:'Check the local configuration, credentials and new private output path.'}`);process.exitCode=1;}
}
