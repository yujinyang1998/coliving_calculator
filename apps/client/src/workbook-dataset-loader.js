export const WORKBOOK_DATABASE_NAME = 'coliving-workbook-household';
export const DATASET_PREFERENCE_KEY = 'coliving-preview-dataset';
const MODES = new Set(['workbook', 'synthetic']);

/** Only an explicit local preference may opt into the synthetic developer data. */
export function resolveDatasetMode({ development, search = '', hash = '', storage } = {}) {
  if (!development) return 'workbook';
  const requested = new URLSearchParams(search).get('dataset')
    || new URLSearchParams(hash.includes('?') ? hash.slice(hash.indexOf('?') + 1) : '').get('dataset');
  if (MODES.has(requested)) return requested;
  try { const saved = storage?.getItem(DATASET_PREFERENCE_KEY); if (MODES.has(saved)) return saved; } catch { /* A blocked preference store must not prevent loading the source. */ }
  return 'workbook';
}

export function rememberDatasetMode(mode, storage) {
  if (!MODES.has(mode)) throw new Error('Choose workbook history or the synthetic developer household.');
  try { storage?.setItem(DATASET_PREFERENCE_KEY, mode); } catch { /* Optional tab preference; household saving still uses IndexedDB. */ }
}

export class WorkbookSourceError extends Error {
  constructor(message) { super(message); this.name = 'WorkbookSourceError'; }
}

export async function loadWorkbookDataset({ development, hostname, fetch: fetchSource = globalThis.fetch } = {}) {
  if (!development || !['localhost', '127.0.0.1', '[::1]', '::1'].includes(hostname)) {
    throw new WorkbookSourceError('Workbook history is available in the local development preview. Open the local preview with the private workbook extracts installed.');
  }
  let response;
  try { response = await fetchSource('/__local/household-history', { headers: { 'X-Local-Verification': '1' }, cache: 'no-store' }); }
  catch { throw new WorkbookSourceError('Workbook history could not be loaded. Check that the local preview is running, then retry.'); }
  if (!response.ok) {
    // Do not surface arbitrary server response bodies, filesystem paths, or raw workbook data.
    const reason = response.status === 409 ? 'The private workbook extracts or corrections are stale.' : 'The verified private workbook extracts are unavailable.';
    throw new WorkbookSourceError(`${reason} Refresh the local verified extracts, then retry loading history.`);
  }
  let dataset;
  try { dataset = await response.json(); } catch { throw new WorkbookSourceError('The local workbook history response is invalid. Refresh the verified extracts, then retry.'); }
  if (!dataset || typeof dataset !== 'object' || Array.isArray(dataset)
    || !dataset.profile || typeof dataset.profile !== 'object' || Array.isArray(dataset.profile)
    || !Array.isArray(dataset.periods) || !dataset.periods.length) {
    throw new WorkbookSourceError('The local workbook history response is invalid. Refresh the verified extracts, then retry.');
  }
  return dataset;
}
