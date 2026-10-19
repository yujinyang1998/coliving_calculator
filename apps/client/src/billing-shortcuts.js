const roomMethods = new Set(['room-max-days', 'room-union-days', 'equal-rooms']);
const sameKeys = (left, right) => [...left].sort().join('\u0000') === [...right].sort().join('\u0000');

// Copy only explicitly named weights for the exact current occupants. Legacy
// positional weights and stale rosters cannot become a guessed room agreement.
export function roomShareSources(policies, targetCategory, rooms) {
  if (!rooms.length) return [];
  return Object.entries(policies || {}).filter(([category, policy]) => category !== targetCategory && roomMethods.has(policy.method)
    && policy.roomSplits && sameKeys(Object.keys(policy.roomSplits), rooms.map(room => room.id))
    && rooms.every(room => {
      const weights = policy.roomSplits[room.id], ids = room.residents.map(person => person.id);
      return weights && sameKeys(Object.keys(weights), ids)
        && ids.every(id => Number.isInteger(weights[id]) && weights[id] >= 0 && weights[id] <= 1000000)
        && ids.some(id => weights[id] > 0);
    })).map(([category, policy]) => ({ category,
    roomSplits: Object.fromEntries(rooms.map(room => [room.id, Object.fromEntries(room.residents.map(person => [person.id, policy.roomSplits[room.id][person.id]]))])) }));
}

export function invoiceBlockerDestination(bill) {
  return '/pages/invoice-detail/index?invoiceId=' + encodeURIComponent(bill.invoiceId)
    + '&action=' + encodeURIComponent(bill.blocker?.code || 'review') + '&billId=' + encodeURIComponent(bill.id);
}

// Pending entries guide the next action but never subtract from settlement.
// Check each bill allocation, so duplicate transfers for one bill cannot hide
// another unpaid bill to the same recipient.
export function pendingTransferSummary(transfers, ownIds, recipientId, obligations) {
  const items = (transfers || []).filter(item => item.status === 'pending' && ownIds.includes(item.fromId) && item.toId === recipientId);
  const amounts = new Map();
  for (const item of items) for (const allocation of item.allocations || []) {
    const key = item.fromId + '\u0000' + allocation.billId;
    amounts.set(key, (amounts.get(key) || 0) + allocation.amountCents);
  }
  const outstanding = (obligations || []).filter(item => ownIds.includes(item.fromId) && item.toId === recipientId && item.remainingCents > 0);
  return { items, amountCents: items.reduce((sum, item) => sum + item.amountCents, 0),
    coversOutstanding: outstanding.length > 0 && outstanding.every(item => (amounts.get(item.fromId + '\u0000' + item.billId) || 0) >= item.remainingCents) };
}
