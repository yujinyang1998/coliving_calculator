import test from 'node:test';
import assert from 'node:assert/strict';
import { createHouseholdDemo, execute, householdView } from '../packages/application/household.js';
import { monthSummary, shiftMonth } from '../packages/application/billing-month.js';
const run=(s,actor,type,fields)=>execute(s,actor,{householdId:s.id,expectedRevision:s.revision,type,...fields});
test('explicit billing month changes grouping without changing charges, dates or payer; finalized and resident edits denied',()=>{
 const s=createHouseholdDemo();
 const updated=run(s,'B','editBill',{billId:'water',patch:{billingMonth:'2025-12'}});
 assert.deepEqual(householdView(s,'A').bills[0].calculation,householdView(updated,'A').bills[0].calculation);
 assert.equal(updated.bills[0].start,s.bills[0].start);
 assert.equal(updated.bills[0].payerId,'A');
 assert.equal(monthSummary(householdView(updated,'A').bills,'2025-12').totalCents,10000);
 assert.equal(monthSummary(householdView(updated,'A').bills,'2026-01').bills.length,0);
 assert.throws(()=>run(s,'C','editBill',{billId:'water',patch:{billingMonth:'2025-12'}}),/Forbidden/);
 for(const billingMonth of ['',undefined,'2026-13','2026-1']) assert.throws(()=>run(s,'A','editBill',{billId:'water',patch:{billingMonth}}),/month/i);
 const final=run(s,'A','finalize',{billId:'water'});
 assert.throws(()=>run(final,'B','editBill',{billId:'water',patch:{billingMonth:'2025-12'}}),/finalized/);
});
test('month navigation, totals and unassigned records',()=>{
 assert.equal(shiftMonth('2026-01',-1),'2025-12');assert.equal(shiftMonth('2025-12',1),'2026-01');
 const bills=[{billingMonth:'2026-01',amount:'10',taxBasis:'inclusive'},{billingMonth:'2026-01',amount:'10',taxBasis:'exclusive'},{amount:'999',taxBasis:'inclusive'}];
 assert.equal(monthSummary(bills,'2026-01').totalCents,2090);
 assert.equal(monthSummary(bills,'2026-01').unassigned.length,1);
});