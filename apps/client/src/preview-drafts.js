const copy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const contentKeys = object => Object.keys(object).filter(key => !['revision', 'reviewMessage', 'mode'].includes(key));

// Rebase clean fields while retaining the user's unsaved values. A reload is an
// explicit chance to review retained edits, not permission to discard them.
export function reconcileDraft(current, before, fresh, { resetKeys = [], reviewChanges = false } = {}) {
  if (!current) return { ...copy(fresh), reviewMessage: '' };
  const keys = contentKeys(fresh);
  const dirty = !!before && keys.some(key => Object.hasOwn(current, key) && !same(current[key], before[key]));
  const changed = !!before && keys.some(key => !same(before[key], fresh[key]));
  for (const [key, value] of Object.entries(fresh)) {
    if (key === 'revision' && current.recoveryStale) continue;
    if (key === 'revision' || resetKeys.includes(key) || !Object.hasOwn(current, key) || same(current[key], before?.[key])) current[key] = copy(value);
  }
  if (resetKeys.length && !keys.some(key => !same(current[key], fresh[key]))) current.reviewMessage = '';
  else if (reviewChanges && dirty && changed) current.reviewMessage = 'Saved details changed. Your unsaved values are kept; review them against the current bill before saving.';
  return current;
}

export function rebaseEditorDrafts(drafts, revision) {
  for (const draft of Object.values(drafts)) {
    if (draft && typeof draft === 'object' && Object.hasOwn(draft, 'revision') && !draft.recoveryStale) draft.revision = revision;
  }
}
