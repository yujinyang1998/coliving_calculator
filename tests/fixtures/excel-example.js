// Synthetic values: no actual tenant, account, date or bill information.
export const example = {
  rooms: [
    { id: 'master', residents: [{ id: 'a', days: 20 }, { id: 'b', days: 10 }] },
    { id: 'room-b', residents: [{ id: 'c', days: 10 }] },
    { id: 'room-c', residents: [{ id: 'd', days: 0 }] },
  ],
  bills: {
    electricity: { amount: '90', multiplier: '1' },
    water: { amount: '40', multiplier: '1' },
    gas: { amount: '8', multiplier: '1' },
    refuse: { amount: '9', multiplier: '1' },
    internet: { amount: '20', multiplier: '1' },
  },
};