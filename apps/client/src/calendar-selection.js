import { validDate } from './date-options.js';
export function toLocalDate(value) {
  if (!validDate(value)) throw new Error('Invalid date');
  const [y,m,d] = value.split('-').map(Number);
  return new Date(y,m-1,d,12);
}
export function fromLocalDate(value) {
  return `${value.getFullYear()}-${String(value.getMonth()+1).padStart(2,'0')}-${String(value.getDate()).padStart(2,'0')}`;
}
export function normalizeDates(values,min,max) {
  if (!Array.isArray(values)) throw new Error('Invalid date list');
  for (const value of values) {
    if (!validDate(value)) throw new Error('Invalid date');
    if (value < min || value > max) throw new Error('Date outside eligible range');
  }
  return [...new Set(values)].sort();
}
export function eligibleDates(start,end) {
  if (!validDate(start)||!validDate(end)||end<start) throw new Error('Invalid date range');
  const days=[],cursor=new Date(start+'T00:00:00Z');
  while(cursor.toISOString().slice(0,10)<=end) {
    if(days.length>=366) throw new Error('Range exceeds 366 days');
    days.push(cursor.toISOString().slice(0,10)); cursor.setUTCDate(cursor.getUTCDate()+1);
  }
  return days;
}
function complement(values,eligible) { return eligible.filter(d=>!values.includes(d)); }
export function selectedDates(present,mode,eligible) { return mode==='absent'?complement(present,eligible):[...present]; }
export function presentDates(selected,mode,eligible) {
  if(!['present','absent'].includes(mode)) throw new Error('Invalid attendance mode');
  const clean=normalizeDates(selected,eligible[0],eligible.at(-1));
  return mode==='absent'?complement(clean,eligible):clean;
}