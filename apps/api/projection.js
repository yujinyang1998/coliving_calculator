import { householdView } from '../../packages/application/household.js';
import { createExactValueCache } from '../../packages/application/exact-value-cache.js';

const pick = (value, keys) => Object.fromEntries(keys.filter(key => value[key] !== undefined).map(key => [key, value[key]]));
const policy = value => ({ ...pick(value, ['method', 'rounding']), privateInputsRestricted: true });
const projectedHouseholds = createExactValueCache({ maxEntries: 16, maxBytes: 8 * 1024 * 1024 });
export function sessionProjection(state, actor) {
  if (typeof actor !== 'string' || !/^[\w-]{1,64}$/.test(actor)) throw new Error('Forbidden: active household membership required');
  // Pure read-model reuse only. The API still verifies Access and reads the
  // current active identity/state on every request. Entire state plus actor
  // must match exactly; a new revision, role, source or private input misses.
  // Invalid views are never cached, and strings cannot be mutated by callers.
  const key = JSON.stringify([actor, state]), cached = projectedHouseholds.get(key);
  if (cached !== undefined) return JSON.parse(cached);
  const view = householdView(state, actor);
  if (view.role !== 'owner') {
    view.privateInputsRestricted = true;
    view.policies = Object.fromEntries(Object.entries(view.policies).map(([category, value]) => [category, policy(value)]));
    view.bills = view.bills.map(bill => ({ ...bill, policy: policy(bill.policy), paymentReference: view.ownResidentIds.includes(bill.payerId) ? bill.paymentReference : '',
      calculation: bill.calculation ? { ...pick(bill.calculation, ['amountCents', 'periodDays', 'method', 'rounding', 'shares', 'version', 'profile', 'rooms', 'members']),
        ...(bill.calculation.lines ? { lines: bill.calculation.lines.map(line => view.ownResidentIds.includes(line.memberId) ? line : pick(line, ['memberId', 'roomId', 'amountCents', 'roundingAdjustmentCents'])) } : {}) } : null,
    }));
    // Related transfers are visible, but raw corrections/audit records can
    // contain a previous private payload and are never a resident read model.
    view.reimbursements = view.reimbursements.map(({ history, ...transfer }) => transfer);
  }
  const result = { actor, state: { id: state.id, revision: state.revision, householdName: state.householdName || 'Household', primaryOwnerId: state.primaryOwnerId,
    members: state.members.map(member => pick(member, ['id', 'role', 'active'])),
    residents: state.residents.map(resident => pick(resident, ['id', 'name', 'accountId', 'roomId'])),
    roomNames: state.roomNames || {} }, view };
  projectedHouseholds.set(key, JSON.stringify(result));
  return result;
}
