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

const cents = n => {
  if (!Number.isSafeInteger(n) || n < 0 || n > 100000000) throw new Error('Invalid non-negative cents');
  return n;
};
function unique(values, label) {
  const ids = new Set();
  for (const value of values) {
    if (typeof value !== 'string' || !/^[\w-]{1,64}$/.test(value) || ids.has(value)) throw new Error(`Invalid or duplicate ${label}`);
    ids.add(value);
  }
  return ids;
}

/** Settlement of already reconciled shares, in one currency.
 * Initial scope: one confirmed full provider payment per bill; no debt simplification.
 * Credits and split/partial provider funding require a separate explicit policy.
 */
export function summarizeSettlement({ members, bills, billPayments, reimbursements }) {
  for (const rows of [members, bills, billPayments, reimbursements]) {
    if (!Array.isArray(rows) || rows.length > 1000) throw new Error('Invalid collection');
  }
  const memberIds = unique(members, 'member');
  const billIds = unique(bills.map(b => b.id), 'bill');
  unique(billPayments.map(p => p.id), 'payment');
  unique(reimbursements.map(p => p.id), 'reimbursement');
  const checkMember = id => { if (!memberIds.has(id)) throw new Error('Unknown member'); };
  const totals = new Map(members.map(id => [id, { id, chargedCents: 0, providerPaidCents: 0,
    sentCents: 0, receivedCents: 0, unfundedCents: 0, owesCents: 0, receivableCents: 0 }]));
  const funding = new Map();
  for (const payment of billPayments) {
    checkMember(payment.payerId); day(payment.paidOn); cents(payment.amountCents);
    if (!billIds.has(payment.billId)) throw new Error('Unknown bill');
    if (funding.has(payment.billId)) throw new Error('Only one full payment per bill supported');
    funding.set(payment.billId, payment);
  }
  const obligations = [];
  for (const bill of bills) {
    cents(bill.amountCents);
    if (!bill.shares || typeof bill.shares !== 'object' || Array.isArray(bill.shares)) throw new Error('Invalid shares');
    const shares = Object.entries(bill.shares);
    for (const [id, value] of shares) { checkMember(id); cents(value); }
    if (shares.reduce((sum, [, value]) => sum + value, 0) !== bill.amountCents) throw new Error('Shares must reconcile');
    const paid = funding.get(bill.id);
    if (paid && paid.amountCents !== bill.amountCents) throw new Error('Only full payment supported');
    if (paid) totals.get(paid.payerId).providerPaidCents += paid.amountCents;
    for (const [id, value] of shares) {
      totals.get(id).chargedCents += value;
      if (!paid) totals.get(id).unfundedCents += value;
      else if (id !== paid.payerId && value) obligations.push({ billId: bill.id,
        fromId: id, toId: paid.payerId, chargedCents: value, remainingCents: value });
    }
  }
  for (const transfer of reimbursements) {
    checkMember(transfer.fromId); checkMember(transfer.toId); day(transfer.paidOn);
    if (transfer.fromId === transfer.toId) throw new Error('Self transfer not allowed');
    if (!['pending', 'confirmed', 'reversed'].includes(transfer.status)) throw new Error('Invalid status');
    if (!cents(transfer.amountCents)) throw new Error('Transfer must be positive');
    if (!Array.isArray(transfer.allocations) || transfer.allocations.length > 1000) throw new Error('Invalid allocations');
    if (transfer.allocations.reduce((sum, a) => sum + cents(a.amountCents), 0) !== transfer.amountCents) throw new Error('Transfer allocations must reconcile');
    for (const allocation of transfer.allocations) {
      const debt = obligations.find(o => o.billId === allocation.billId && o.fromId === transfer.fromId && o.toId === transfer.toId);
      if (!debt) throw new Error('Unknown reimbursement obligation');
      if (transfer.status === 'confirmed') {
        if (allocation.amountCents > debt.remainingCents) throw new Error('Reimbursement exceeds outstanding obligation');
        debt.remainingCents -= allocation.amountCents;
      }
    }
    if (transfer.status === 'confirmed') {
      totals.get(transfer.fromId).sentCents += transfer.amountCents;
      totals.get(transfer.toId).receivedCents += transfer.amountCents;
    }
  }
  for (const debt of obligations) {
    totals.get(debt.fromId).owesCents += debt.remainingCents;
    totals.get(debt.toId).receivableCents += debt.remainingCents;
  }
  return { obligations, members: [...totals.values()].map(m => ({ ...m,
    netReceivableCents: m.receivableCents - m.owesCents })) };
}