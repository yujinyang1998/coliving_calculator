// Workbook chronology starts in 2025, as confirmed by its owner.
export function workbookPeriods(rows) {
 const months=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
 let year=2025, previous=0;
 const seen=new Set();
 return rows.filter(r=>r.sheet!==1).sort((a,b)=>a.sheet-b.sheet).map(row=>{
  if(seen.has(row.sheet))throw Error('Duplicate source worksheet');
  seen.add(row.sheet);
  const match=row.label.match(/(\d{1,2})\s*([a-z]+)\s*-\s*(\d{1,2})[\s-]*([a-z]+)/i);
  if(!match)throw Error(`Unrecognized period on worksheet ${row.sheet}`);
  const startMonth=months.indexOf(match[2].slice(0,3).toLowerCase())+1;
  const endMonth=months.indexOf(match[4].slice(0,3).toLowerCase())+1;
  if(!startMonth||!endMonth)throw Error('Invalid period month');
  if(startMonth<previous)year++;
  previous=startMonth;
  const iso=(y,m,d)=>{
   const value=`${y}-${String(m).padStart(2,'0')}-${String(Number(d)).padStart(2,'0')}`;
   if(new Date(value+'T00:00:00Z').toISOString().slice(0,10)!==value)throw Error('Invalid period date');
   return value;
  };
  const start=iso(year,startMonth,match[1]),end=iso(year+(endMonth<startMonth?1:0),endMonth,match[3]);
  const format=value=>new Date(value+'T00:00:00Z').toLocaleDateString('en-US',{month:'long',day:'numeric',year:'numeric',timeZone:'UTC'});
  return {...row,periodStart:start,periodEnd:end,periodLabel:`${format(start)} – ${format(end)}`};
 });
}