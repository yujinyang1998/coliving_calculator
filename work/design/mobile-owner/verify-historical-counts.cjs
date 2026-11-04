const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');

// Independently specified arithmetic for local design evidence. No daily dates
// are manufactured from a count, and no production records are written.
(async()=>{
 const {calculateCharge,getHistoricalCountEvidence}=await import(pathToFileURL(path.join(__dirname,'bill-calculation.js')).href);
 const start='2026-09-16',end='2026-10-15';
 const people=['alex','maya','jay'].map((id,index)=>({id,name:id,start:'2026-08-16',end:null,assignments:[{roomId:'room-'+index,start:'2026-08-16',end:null}]}));
 const counts=[30,20,15].map((presentDays,index)=>({id:'count-'+index,personId:people[index].id,start,end,presentDays,guestDays:0,confirmed:true}));
 const charge={cents:30000,start,end,participantIds:['alex','maya','jay'],method:'person-days'};
 const calculate=(overrides={})=>calculateCharge({charge,people,historicalCounts:counts,...overrides});
 const original=structuredClone(counts),attendance={};
 const result=calculate({attendance});
 // $300 × 30:20:15 = $138.46, $92.31, $69.23 after largest-remainder cents.
 assert.equal(result.ready,true);assert.deepEqual(result.shares,{alex:13846,jay:6923,maya:9231});assert.equal(result.evidence,'historical-counts');
 assert.deepEqual(calculate({charge:{...charge,method:'room-max-days'}}).shares,result.shares);
 assert.deepEqual(counts,original);assert.deepEqual(attendance,{},'Counts must not paint fictional calendar records');
 assert.equal(calculate({historicalCounts:counts.map(value=>({...value,presentDays:null,confirmed:false}))}).ready,false,'Blank means unknown');
 assert.equal(calculate({historicalCounts:counts.map(value=>({...value,guestDays:null}))}).ready,false,'Blank guests are not zero');
 assert.equal(calculate({historicalCounts:counts.map(value=>({...value,presentDays:31}))}).ready,false,'Counts cannot exceed eligible days');
 assert.equal(getHistoricalCountEvidence({personId:'alex',start,end:'2026-10-14',method:'person-days',people,historicalCounts:counts}).ready,false,'Count coverage must match actual bill dates');
 assert.equal(calculate({historicalCounts:[...counts,{...counts[0],id:'duplicate'}]}).ready,false,'Ambiguous duplicate counts must be reviewed');
 const union=calculate({charge:{...charge,method:'room-union-days'}});assert.equal(union.ready,false);assert.match(union.blockers[0].message,/daily dates/);
 const shared=structuredClone(people);shared[1].assignments[0].roomId='room-0';assert.equal(calculate({charge:{...charge,method:'room-max-days'},people:shared}).ready,false,'Shared-room overlap cannot be inferred from counts');
 const moved=structuredClone(people);moved[2].assignments=[{roomId:'room-2',start:'2026-08-16',end:'2026-09-30'},{roomId:'room-3',start:'2026-10-01',end:null}];assert.equal(calculate({charge:{...charge,method:'room-max-days'},people:moved}).ready,false,'Moves require dates for a room-day rule');assert.equal(calculate({people:moved}).ready,true,'Person-days do not need room dates');
 const zero=calculate({historicalCounts:counts.map(value=>({...value,presentDays:0}))});assert.equal(zero.fallbackApplied,true);assert.deepEqual(zero.shares,{alex:10000,jay:10000,maya:10000});
 const guest=calculate({historicalCounts:counts.map((value,index)=>({...value,presentDays:0,guestDays:index===2?5:0}))});assert.equal(guest.fallbackApplied,false);assert.deepEqual(guest.shares,{alex:0,jay:30000,maya:0},'Guest usage belongs to its host');
 const tenancy=structuredClone(people);tenancy[2].start='2026-10-11';assert.equal(calculate({people:tenancy}).ready,false,'Jay cannot have 15 Present days within a five-day tenancy');
 const clipped=calculate({people:tenancy,historicalCounts:counts.map(value=>({...value,presentDays:0}))});assert.equal(clipped.fallbackApplied,true);assert.deepEqual(clipped.shares,{alex:13846,jay:2308,maya:13846},'Zero-Present fallback uses eligible tenancy lengths 30:30:5');
 console.log('PASS: historical counts preserve evidence and exact cents; range/tenancy limits, unknown vs zero, guest units, full-absence fallback and unsupported room evidence are guarded.');
})().catch(error=>{console.error(error);process.exitCode=1;});
