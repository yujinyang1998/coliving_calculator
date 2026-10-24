import { readFile } from 'node:fs/promises';
import { verifyBackupIntegrity } from './backup-format.js';
import { stateEvidence } from './household-migration.js';
import { readSavedEnvelope } from '../../apps/client/src/preview-repository.js';
import { upgradeHouseholdState } from '../../packages/application/household.js';

try {
  if (process.argv.length !== 3) throw new Error('Usage: node tools/migration/verify-backup.js <backup.json>');
  const backup = JSON.parse(await readFile(process.argv[2], 'utf8'));
  await verifyBackupIntegrity(backup);
  const state = upgradeHouseholdState(readSavedEnvelope(backup.envelope)), evidence = stateEvidence(state);
  if (evidence.collections.importedPeriods.count !== 19 || evidence.importedCategories !== 95) throw new Error('Expected 19 corrected periods and 95 category records. Review this backup.');
  console.log(JSON.stringify({ verified: true, sourceChecksum: backup.integrity.envelope, revision: state.revision, schemaVersion: state.schemaVersion,
    importedPeriods: state.importedPeriods.length, importedCategories: evidence.importedCategories, ordinaryBills: state.bills.length,
    snapshots: state.bills.filter(bill => bill.snapshot).length + state.importedClaims.length,
    paymentRecords: state.billPayments.length + state.importedProviderPayments.length,
    transferRecords: state.reimbursements.length + state.historicalReconciliations.length,
    commandReceipts: state.appliedCommands.length, localDraftCopies: backup.recoveryEntries.length,
    stateBytes: Buffer.byteLength(JSON.stringify(state)) }, null, 2));
} catch (error) {
  console.error(error instanceof SyntaxError ? 'The backup file is not valid JSON.'
    : error.message?.startsWith('ENOENT') ? 'Backup file was not found.' : error.message);
  process.exitCode = 1;
}
