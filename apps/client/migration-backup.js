import { readSavedHousehold, collectRecoveryStorage, createBrowserBackup } from '../../tools/migration/backup-format.js';

const button = document.querySelector('#download-backup'), status = document.querySelector('#status');
const allowed = import.meta.env.DEV && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
if (!allowed) { button.disabled = true; status.textContent = 'Backup export is available only in the local development preview.'; }
button.addEventListener('click', async () => {
  if (!allowed) return;
  button.disabled = true; status.textContent = 'Reading saved data…';
  try {
    const envelope = await readSavedHousehold();
    const recoveryEntries = collectRecoveryStorage(sessionStorage, envelope.state.id);
    const backup = await createBrowserBackup(envelope, recoveryEntries, { origin: location.origin });
    const blob = new Blob([JSON.stringify(backup, null, 2) + '\n'], { type: 'application/json' });
    const url = URL.createObjectURL(blob), link = document.createElement('a');
    link.href = url; link.download = `coliving-household-backup-${backup.exportedAt.replace(/[:.]/g, '-')}.json`;
    link.click(); setTimeout(() => URL.revokeObjectURL(url), 10000);
    status.textContent = `Backup prepared for download. Saved revision: ${envelope.state.revision}. Imported periods: ${envelope.state.importedPeriods?.length || 0}. Draft recovery copies: ${recoveryEntries.length}.\nSHA-256: ${backup.integrity.envelope}\nThe original browser data is unchanged.`;
  } catch (error) { status.textContent = error.message || 'Backup failed. Keep the original tab open and retry.'; }
  finally { button.disabled = false; }
});
