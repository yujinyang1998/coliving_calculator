// Date defaults are Singapore calendar dates, independent of the device timezone.
export function todayInSingapore(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Singapore', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const part = key => parts.find(value => value.type === key).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}
export const currentSingaporeMonth = now => todayInSingapore(now).slice(0, 7);
