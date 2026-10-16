import { preview } from './model.js';
import { reconcileInvoices } from '../../../packages/calculation/index.js';
import { calculateBilling } from '../../../packages/calculation/billing.js';
import { summarizeSettlement } from '../../../packages/calculation/settlement.js';

export const categories = ['electricity', 'water', 'gas', 'refuse', 'internet'];
export const methods = ['person-days', 'room-max-days', 'room-union-days', 'equal-rooms', 'equal-people'];
const defaults = ['room-max-days', 'person-days', 'person-days', 'equal-rooms', 'equal-people'];
export const money = cents => (cents / 100).toFixed(2);
export function cents(value) {
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(String(value))) throw new Error('Enter a non-negative amount with at most two decimals');
  const [whole, part = ''] = String(value).split('.');
  return Number(whole) * 100 + Number(part.padEnd(2, '0'));
}
export function compareWorkbook(draft, source) {
  const state = preview(draft);
  if (!state.result || !source) return { ...state, matches: false, differences: [] };
  const differences = state.result.rooms.map((room, i) => room.total.value - source.expected.rooms[i]);
  return { ...state, differences, matches: differences.every(d => Math.abs(d) < 0.000001)
    && Math.abs(state.result.total.value - source.expected.total) < 0.000001 };
}
export function reconciliationPreview(draft, invoices) {
  const state = preview(draft);
  if (!state.result) return state;
  return { ...state, ...reconcileInvoices(state.result, invoices) };
}
export function createBillingDraft(workbook, source = null) {
  return { roundingAccepted: false, splitA: '', splitB: '',
    members: workbook.rooms.flatMap(room => room.residents.map(p => ({ id: p.id, roomId: room.id, stays: [] }))),
    bills: categories.map((category, i) => ({ id: category, category, amount: '',
      sourceAmount: workbook.bills[category].amount, sourceMultiplier: workbook.bills[category].multiplier,
      start: category === 'electricity' ? source?.electricityPeriod?.start || '' : '',
      end: category === 'electricity' ? source?.electricityPeriod?.end || '' : '', method: defaults[i] })),
  };
}
export function billingPreview(draft) {
  try {
    if (!draft.roundingAccepted) throw new Error('Choose the cent-rounding policy to enable payable preview');
    const bills = draft.bills.map(b => {
      const roomBased = b.method.startsWith('room-') || b.method === 'equal-rooms';
      const roomSplits = {};
      if (roomBased) {
        for (const roomId of new Set(draft.members.map(m => m.roomId))) {
          const occupants = draft.members.filter(m => m.roomId === roomId);
          if (occupants.length > 1) {
            const weights = [draft.splitA, draft.splitB];
            if (occupants.length !== 2 || weights.some(w => !/^\d+$/.test(w))) throw new Error('Enter both shared-room split weights');
            roomSplits[roomId] = Object.fromEntries(occupants.map((m, i) => [m.id, Number(weights[i])]));
          }
        }
      }
      return { id: b.id, category: b.category, currency: 'SGD', amountCents: cents(b.amount),
        start: b.start, end: b.end, method: b.method, participantIds: draft.members.map(m => m.id), roomSplits };
    });
    return { result: calculateBilling({ profile: 'presence-v1', rounding: 'member-largest-remainder-v1', currency: 'SGD',
      members: draft.members.map(m => ({ ...m, stays: m.stays.map(s => ({ start: s.start, end: s.end || null })) })), bills }), error: '' };
  } catch (error) { return { result: null, error: error.message }; }
}
export function settlementPreview(result, payments, transfers) {
  if (!result) return { result: null, error: 'Complete valid billing inputs first' };
  try {
    return { result: summarizeSettlement({ members: result.members.map(m => m.id), bills: result.bills,
      billPayments: payments.map((p, i) => ({ ...p, id: `payment-${i}`, amountCents: cents(p.amount) })),
      reimbursements: transfers.map((t, i) => ({ ...t, id: `transfer-${i}`, amountCents: cents(t.amount),
        allocations: [{ billId: t.billId, amountCents: cents(t.amount) }] })),
    }), error: '' };
  } catch (error) { return { result: null, error: error.message }; }
}