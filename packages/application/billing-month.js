import { amountCents } from '../calculation/manual-billing.js';
export function validMonth(value) { return typeof value === 'string' && /^(19\d{2}|20\d{2}|2100)-(0[1-9]|1[0-2])$/.test(value); }
export function requireMonth(value) { if (!validMonth(value)) throw new Error('Choose a valid billing month (1900–2100)'); }
export function shiftMonth(value, delta) {
 requireMonth(value);
 const date=new Date(Date.UTC(Number(value.slice(0,4)),Number(value.slice(5))-1+delta,1));
 const next=date.toISOString().slice(0,7);requireMonth(next);return next;
}
export function monthSummary(bills, month) {
 requireMonth(month);
 const selected=bills.filter(b=>b.billingMonth===month);
 return { bills:selected, unassigned:bills.filter(b=>!validMonth(b.billingMonth)), totalCents:selected.reduce((sum,b)=>sum+amountCents(b.amount,b.taxBasis),0) };
}