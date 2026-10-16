// Audited cell overlay only. Cached results remain historical evidence, never
// advertised as recalculated workbook caches. Consumers calculate fresh results.
export function applyCorrections(report, audit) {
  if (audit.sourceSha256 !== report.sha256) throw new Error('Correction source mismatch');
  const result = structuredClone(report);
  for (const change of audit.changes) {
    const cell = result.sheets.find(s => s.sheet === change.sheet)?.cells[change.cell];
    if (!cell || cell[change.field] !== change.before) throw new Error('Correction old value mismatch');
    if (!['value', 'formula'].includes(change.field)) throw new Error('Invalid correction field');
    cell[change.field] = change.after;
  }
  return result;
}