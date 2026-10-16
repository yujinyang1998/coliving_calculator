// Presentation-only literals shared by both screens. Keys are stable engine IDs.
export const allocationOptions = {
  'person-days': { label: 'By each person’s days present', description: 'Split in proportion to each resident’s attendance. Someone present for 20 days pays twice as much as someone present for 10 days.' },
  'room-max-days': { label: 'By room — highest attendance count', description: 'For each room, use the largest days-present count among its occupants. Example: 20 days and 10 days count as 20 room-days, not 30. This matches Excel’s electricity rule; it does not count actual occupied dates. The app divides the room charge using shared-room weights; Excel leaves it combined.' },
  'room-union-days': { label: 'By room — actual occupied dates', description: 'Count each date when at least one roommate was present, once per room. Requires actual presence dates, not just day counts. Divide its charge using the shared-room weights.' },
  'equal-rooms': { label: 'Equally between rooms', description: 'Each participating room pays the same amount, regardless of attendance. Divide shared-room charges using the selected weights.' },
  'equal-people': { label: 'Equally between people', description: 'Each participating resident pays the same amount, including residents with zero attendance.' },
};
export const gstOptions = {
  inclusive: { label: 'GST included', description: 'The entered amount already includes GST. No additional GST is added.' },
  exclusive: { label: 'GST excluded', description: 'This calculator adds 9% GST to the entered amount and rounds the bill total to cents. Compare the result with the invoice; item-level tax rounding may differ.' },
};
export const roleDescriptions = {
  owner: 'Can manage bills, splitting rules, residents, and attendance. Co-owner edits do not change who paid the bill.',
  resident: 'Can edit their own attendance for open bills. Bill amounts and splitting rules are read-only.',
};
export const statusDescriptions = {
  pending: 'Recorded but not confirmed. Does not reduce the outstanding debt.',
  confirmed: 'Confirmed reimbursement. Reduces the outstanding debt for the selected bill and recipient.',
  reversed: 'Excluded from settlement because the reimbursement was reversed. Does not reduce the outstanding debt.',
};
export const helpText = {
  weights: 'Relative shares within a room: 1:1 means equal shares; 2:1 means the first occupant pays twice as much. Used only for room-based methods.',
  rounding: 'Round shares down to cents, then distribute leftover cents to the largest fractional remainders. Ties use stable resident IDs.',
  corrected: 'Uses the approved corrections while preserving the original workbook. Invoice rounding differences remain explicit and unallocated; missing source bills remain unverified.',
  original: 'Uses the unchanged workbook inputs, including historical discrepancies, so you can compare with its recorded totals.',
};