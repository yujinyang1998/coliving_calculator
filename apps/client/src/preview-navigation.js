let destination = '/pages/index/index';
const routes = new Set(['overview','bills','bill-detail','invoice-detail','bill-add','attendance','balances','reimbursements','people','splitting','settings','account','households','household-add','join']);
export function rememberDestination(section, details = {}) {
  if (!routes.has(section)) return;
  destination = `/pages/${section === 'overview' ? 'index' : section}/index`;
  const query = typeof details === 'string' ? { billId: details } : details;
  const entries = ['billId','invoiceId','residentId','recipientId','action'].filter(key => typeof query[key] === 'string' && /^[\w-]{1,128}$/.test(query[key]));
  if (entries.length) destination += '?' + entries.map(key => `${key}=${encodeURIComponent(query[key])}`).join('&');
}
export function takeDestination() { const next = destination; destination = '/pages/index/index'; return next; }
