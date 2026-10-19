import { attendanceRequired } from '../../../packages/application/household-billing.js';

export function invoiceNextAction(invoice, bills, { owner = false, residentIds = [] } = {}) {
  const detail = (action = '', billId = '') => '/pages/invoice-detail/index?invoiceId=' + encodeURIComponent(invoice.id)
    + (action ? '&action=' + action : '') + (billId ? '&billId=' + encodeURIComponent(billId) : '');
  if (owner && invoice.readyCount) return { label: 'Review shares', url: detail('review') };
  for (const bill of bills) {
    if (bill.status !== 'draft' || bill.attendanceMode !== 'dates' || !attendanceRequired(bill.policy?.method)) continue;
    const residentId = residentIds.find(id => bill.participantIds.includes(id) && bill.attendanceEntries?.[id]?.status !== 'submitted');
    if (residentId) return { label: 'Submit attendance', url: '/pages/attendance/index?billId=' + encodeURIComponent(bill.id) + '&residentId=' + encodeURIComponent(residentId) };
  }
  if (owner) {
    const blocked = bills.find(bill => bill.blocker);
    if (blocked?.blocker.code === 'attendance') return { label: 'View attendance', url: '/pages/attendance/index?billId=' + encodeURIComponent(blocked.id) };
    if (blocked) return { label: blocked.blocker.label, url: detail(blocked.blocker.code, blocked.id) };
    if (invoice.unpaidCount) return { label: invoice.unpaidCount < invoice.billIds.length ? 'Record remaining payment' : 'Record provider payment', url: detail('payment') };
  }
  return { label: 'View shares', url: detail() };
}
