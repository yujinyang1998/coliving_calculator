export function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value + 'T00:00:00Z'))
    && new Date(value + 'T00:00:00Z').toISOString().slice(0,10) === value;
}
export function calendarDays(year, month) {
  const first = new Date(Date.UTC(year,month-1,1)).getUTCDay();
  const count = new Date(Date.UTC(year,month,0)).getUTCDate();
  return [...Array(first).fill(null), ...Array.from({length:count},(_,i)=>`${year}-${String(month).padStart(2,'0')}-${String(i+1).padStart(2,'0')}`)];
}