const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {pathToFileURL}=require('node:url');

(async()=>{
 const {calculateCharge}=await import(pathToFileURL(path.join(__dirname,'bill-calculation.js')).href);
 class FixtureDate extends Date{constructor(...args){super(...(args.length?args:[Date.UTC(2026,10,3,4)]));}static now(){return Date.UTC(2026,10,3,4);}}
 function fixture(){
  const window={ownerBillCalculation:{calculateCharge}},context={window,structuredClone,Date:FixtureDate,Intl,URL,Blob,setTimeout,clearTimeout};
  const load=file=>vm.runInNewContext([...fs.readFileSync(path.join(__dirname,file),'utf8').matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map(match=>match[1]).join('\n'),context,{filename:file});
  load('recipient-data.html');load('resident-bills-data.html');window.ownerResidentBillsData.prepareFixture();
  const data=window.ownerRecipientData,state=data.getState(),home=state.households.find(home=>home.id==='willow-house');
  home.accounts['willow-alex']={accountId:'sample-bills-alex',email:'private-alex@example.invalid',linkedAt:'2026-06-01T00:00:00Z',invitationId:null};assert.equal(data.hydrate(state),true);
  load('resident-payments-data.html');load('resident-settings-exports.html');
  return {window,data,api:window.ownerResidentSettingsExports,bills:window.ownerResidentBillsData,payments:window.ownerResidentPaymentsData,jay:'sample-bills-jay',alex:'sample-bills-alex',hid:'willow-house'};
 }
 const plain=value=>JSON.parse(JSON.stringify(value)),ok=result=>{assert.equal(result.ok,true,result.error);return result;};
 let f=fixture();let {api,data,payments,bills,jay,alex,hid}=f;
 const before=JSON.stringify(data.getState()),initial=api.get(jay,hid);
 assert.deepEqual(plain(initial.periods.map(period=>[period.key,period.householdTotalCents,period.personalShareCents,period.shareStatus])),[['2026-09',27030,9010,'Published'],['2026-10',25500,2500,'Published'],['2026-11',23600,null,'Awaiting attendance']]);
 assert.equal(initial.settlements.reduce((sum,row)=>sum+row.outstandingCents,0),6510);
 assert.equal(initial.settlements.reduce((sum,row)=>sum+row.receivableCents,0),4000);
 assert.ok(initial.periods[2].bills.every(bill=>bill.personalShareCents===null&&bill.personalDays===null&&bill.guestDays===null));
 assert.ok(initial.periods[1].bills.filter(bill=>['Water','Gas','Electricity'].includes(bill.category)).every(bill=>bill.personalShareCents===0),'Known zero shares remain zero.');
 assert.deepEqual(plain(initial.attendance.find(row=>row.date==='2026-11-02')),{date:'2026-11-02',presence:'Unconfirmed',guestCount:2});
 assert.equal(initial.attendance.some(row=>row.date==='2026-11-01'),false,'Unknown unsaved dates are not invented.');
 assert.equal(initial.attendance.find(row=>row.date==='2026-10-01').presence,'Away','Exports use Jay\'s own saved attendance, not another resident\'s Present entry.');
 assert.equal(JSON.stringify(data.getState()),before,'Reading exports cannot alter attendance or memberships.');
 assert.ok(!/example\.invalid|accounts|invitations|password|roomSplits|attendanceSnapshot/.test(JSON.stringify(initial)));
 assert.throws(()=>api.get('stranger',hid),/cannot export/);assert.throws(()=>api.json(jay,'maple-house'),/cannot export/);assert.throws(()=>api.get(jay,hid,{range:'selected',periodKeys:[]}),/at least one/);assert.throws(()=>api.get(jay,hid,{range:'everything'}),/Choose/);
 const selected=api.get(jay,hid,{range:'selected',periodKeys:['2026-10']});
 assert.deepEqual(plain(selected.periods.map(row=>row.key)),['2026-10']);
 assert.ok(selected.attendance.some(row=>row.date==='2026-10-31'),'Fixed October bills include saved dates through their actual service end.');
 assert.equal(selected.attendance.some(row=>row.date==='2026-09-15'),false);
 assert.equal(selected.periods[0].end,'2026-10-15');assert.equal(selected.periods[0].bills.find(row=>row.category==='Internet').end,'2026-10-31');
 assert.equal(selected.payments.length,0,'A wholly unrelated September receipt is omitted from October selection.');
 const sent=ok(payments.record(jay,hid,{direction:'sent',personId:'willow-alex',amountCents:6200,paidOn:'2026-11-03'}));
 let october=api.get(jay,hid,{range:'selected',periodKeys:['2026-10']}),receipt=october.payments.find(row=>row.id===sent.paymentId);
 assert.equal(receipt.status,'pending');assert.equal(october.settlements[0].outstandingCents,500,'A pending report is not confirmed money.');
 assert.equal(receipt.amountCents,6200);assert.deepEqual(plain(receipt.allocations.map(row=>[row.periodKey,row.amountCents,row.inSelectedPeriods])),[['2026-09',6010,false],['2026-10',190,true]]);
 const paymentRows=api.buildWorkbookRows(october).Payments;
 assert.equal(paymentRows.filter(row=>row['Payment amount SGD']!=null).length,1);assert.equal(paymentRows.reduce((sum,row)=>sum+(row['Payment amount SGD']||0),0),62);
 assert.equal(paymentRows.find(row=>row['Period key']==='2026-09'&&row['Record type']==='Allocation').Scope,'Outside selected periods');
 ok(payments.change(alex,hid,{id:sent.paymentId,action:'confirm'}));october=api.get(jay,hid,{range:'selected',periodKeys:['2026-10']});assert.equal(october.settlements[0].outstandingCents,310);assert.equal(october.settlements[0].personalShareCents,2500);
 const workbookRows=api.buildWorkbookRows(initial);
 assert.deepEqual(Object.keys(workbookRows),['Bills','Attendance','Settlements','Payments']);
 assert.ok(workbookRows.Bills.filter(row=>row['Period key']==='2026-11').every(row=>row['Your share SGD']===null));
 assert.equal(workbookRows.Bills.reduce((sum,row)=>sum+(row['Your share SGD']||0),0),115.1);
 assert.equal(workbookRows.Settlements.filter(row=>row['Record type']==='Your published share').reduce((sum,row)=>sum+row['Your share SGD'],0),115.1);
 const exported=api.json(jay,hid);assert.match(exported.filename,/Willow-House-Jay-all-history-2026-11-03\.json$/);assert.equal(JSON.parse(await exported.blob.text()).scope.range,'all');

 // An advance clears old debt; a refund and later automatic application retain
 // one source receipt even when exporting only the later billing period.
 f=fixture();({api,data,payments,bills,jay,alex,hid}=f);
 const advance=ok(payments.record(alex,hid,{direction:'received',personId:'willow-jay',amountCents:10000,paidOn:'2026-11-03'}));
 const refund=ok(payments.refund(alex,hid,{creditId:advance.paymentId,direction:'sent',amountCents:2000,paidOn:'2026-11-03'}));ok(payments.change(jay,hid,{id:refund.paymentId,action:'confirm'}));
 const originalSource=bills.paymentSource;bills.paymentSource=id=>{const value=originalSource(id);if(id===hid)value.obligations.push({id:'test-next-charge',fromId:'willow-jay',toId:'willow-alex',amountCents:1000,periodKey:'2026-11',label:'Oct–Nov 2026',start:'2026-10-16',end:'2026-11-15',settlementId:'test-issued-november',bills:[]});return value;};
 const november=api.get(jay,hid,{range:'selected',periodKeys:['2026-11']});
 assert.equal(november.payments.length,2);assert.equal(new Set(november.payments.map(row=>row.id)).size,2);
 const source=november.payments.find(row=>row.id===advance.paymentId),returned=november.payments.find(row=>row.id===refund.paymentId);
 assert.equal(source.amountCents,10000);assert.equal(source.allocations.reduce((sum,row)=>sum+row.amountCents,0),6510);assert.equal(source.creditApplications[0].amountCents,1000);assert.equal(source.creditApplications[0].inSelectedPeriods,true);
 assert.ok(source.allocations.every(row=>row.inSelectedPeriods===false));assert.equal(returned.sourceCreditId,source.id);assert.equal(returned.amountCents,2000);assert.equal(returned.scope,'Related source or refund');
 assert.equal(november.credits[0].originalCents,3490);assert.equal(november.credits[0].refundedCents,2000);assert.equal(november.credits[0].appliedCents,1000);assert.equal(november.credits[0].remainingCents,490);
 const novemberRows=api.buildWorkbookRows(november).Payments;assert.equal(novemberRows.filter(row=>row['Record type']==='Payment').reduce((sum,row)=>sum+row['Payment amount SGD'],0),100);assert.equal(novemberRows.filter(row=>row['Record type']==='Refund').reduce((sum,row)=>sum+row['Payment amount SGD'],0),20);assert.ok(novemberRows.filter(row=>['Allocation','Credit application','History','Credit balance'].includes(row['Record type'])).every(row=>row['Payment amount SGD']==null));

 // Restrict selectable months, but never drop accessible saved history from a
 // full download simply because navigation currently hides that month.
 const originalGet=bills.get;bills.get=(accountId,householdId,options)=>{const value=originalGet(accountId,householdId,options);if(value){const future=structuredClone(value.periods[0]);future.key='2027-01';future.label='Dec–Jan 2027';future.start='2026-12-16';future.end='2027-01-15';value.periods.push(future);value.ownerSnapshot={accounts:{email:'secret@example.invalid'},otherAttendance:{'2026-11-03':true}};}return value;};
 assert.ok(!api.periods(jay,hid).some(period=>period.key==='2027-01'));assert.throws(()=>api.get(jay,hid,{range:'selected',periodKeys:['2027-01']}),/available/);
 assert.ok(api.get(jay,hid).periods.some(period=>period.key==='2027-01'));assert.ok(JSON.parse(await api.json(jay,hid).blob.text()).periods.some(period=>period.key==='2027-01'));assert.ok(!JSON.stringify(api.get(jay,hid)).includes('secret@example.invalid'));
 bills.get=originalGet;

 // Adversarial extra API fields are not recursively serialized. Even an
 // accidentally broader payments projection is re-filtered by participant.
 const originalPaymentsGet=payments.get;payments.get=(...args)=>{const value=originalPaymentsGet(...args);value.payments.push({id:'unrelated-secret',fromId:'willow-maya',toId:'willow-alex',amountCents:99999,kind:'payment',status:'confirmed',allocations:[],history:[]});value.accounts={email:'private@example.invalid'};value.payments[0].secret={email:'private@example.invalid'};return value;};
 assert.ok(!/unrelated-secret|private@example.invalid|"secret"/.test(JSON.stringify(api.get(jay,hid))));payments.get=originalPaymentsGet;

 // Exercise the workbook writer with text that spreadsheet applications could
 // interpret as a formula if the exporter changed cell types or emitted CSV.
 const originalMembership=data.getMembership;data.getMembership=(...args)=>{const value=originalMembership(...args);if(value){value.householdName='=1+1';value.residentName='@SUM(A1:A2)';}return value;};
 let writtenBook;
 const letters=index=>{let value='';for(index++;index;index=Math.floor((index-1)/26))value=String.fromCharCode(65+(index-1)%26)+value;return value;};
 f.window.XLSX={utils:{book_new:()=>({Sheets:{}}),json_to_sheet:(rows,{header})=>{const sheet={};[header,...rows.map(row=>header.map(key=>row[key]))].forEach((row,r)=>row.forEach((value,c)=>{if(value!=null)sheet[letters(c)+(r+1)]={v:value,t:typeof value==='number'?'n':'s',f:'injected-by-test'};}));sheet['!ref']='A1:Z'+(rows.length+1);return sheet;},book_append_sheet:(book,sheet,name)=>{book.Sheets[name]=sheet;},decode_cell:address=>({c:[...address.match(/^[A-Z]+/)[0]].reduce((sum,char)=>sum*26+char.charCodeAt(0)-64,0)-1})},write:book=>{writtenBook=book;return new Uint8Array([80,75,3,4]);}};
 const excel=await api.workbook(jay,hid,{range:'all'});assert.equal(excel.blob.type,'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');assert.deepEqual(Object.keys(writtenBook.Sheets),['Bills','Attendance','Settlements','Payments']);
 assert.equal(writtenBook.Sheets.Bills.A2.v,'=1+1');assert.equal(writtenBook.Sheets.Bills.A2.t,'s');assert.equal(writtenBook.Sheets.Bills.B2.v,'@SUM(A1:A2)');
 for(const sheet of Object.values(writtenBook.Sheets))for(const [address,cell] of Object.entries(sheet))if(!address.startsWith('!'))assert.equal(Object.hasOwn(cell,'f'),false,'Spreadsheet formula properties are never exported.');
 assert.ok(!/fetch\s*\(|XMLHttpRequest/.test(fs.readFileSync(path.join(__dirname,'resident-settings-exports.html'),'utf8')));
 console.log('PASS resident settings exports: exact own shares/balances, saved attendance/guests, membership privacy, unknown vs zero, service dates, selected-period whole receipts, credit/refund source chains, complete history, four sheets, text/formula safety and full resident JSON.');
})().catch(error=>{console.error(error);process.exitCode=1;});
