// Date-only inclusive intervals. No clock, timezone, UI or persistence dependencies.
function day(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Invalid date');
  const time = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) throw new Error('Invalid date');
  return time / 86400000;
}

export function eligibleDays(start, end, stays) {
  const first = day(start), last = day(end);
  if (last < first) throw new Error('Invalid bill range');
  if (!Array.isArray(stays)) throw new Error('Invalid stays');
  const intervals = stays.map(stay => {
    const a = day(stay.start), b = stay.end == null ? last : day(stay.end);
    if (stay.end != null && b < a) throw new Error('Invalid stay range');
    return [Math.max(first, a), Math.min(last, b)];
  }).filter(([a, b]) => a <= b).sort((a, b) => a[0] - b[0]);
  let days = 0, cursor = first - 1;
  for (const [a, b] of intervals) {
    days += Math.max(0, b - Math.max(a, cursor + 1) + 1);
    cursor = Math.max(cursor, b);
  }
  return days;
}

