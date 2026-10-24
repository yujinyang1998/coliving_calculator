export class SharedRepositoryError extends Error {
  constructor(message, code = 'NETWORK', status = 0) {
    super(message); this.name = 'SharedRepositoryError'; this.code = code; this.status = status;
  }
}

export function assertSharedSession(value) {
  const state = value?.state, view = value?.view;
  if (typeof value?.actor !== 'string' || !value.actor || typeof state?.id !== 'string'
    || !Number.isSafeInteger(state.revision) || state.revision < 0
    || !Array.isArray(state.members) || !Array.isArray(state.residents)
    || !state.members.some(member => member.id === value.actor && member.active)
    || !view || !['owner', 'resident'].includes(view.role)
    || !Array.isArray(view.bills) || !Array.isArray(view.residents) || !Array.isArray(view.members)
    || !view.policies || !Array.isArray(view.importedPeriods)) {
    throw new SharedRepositoryError('The server returned an incomplete household. Reload before making changes.', 'RESPONSE');
  }
  return value;
}

export function createSharedRepository({ fetcher = globalThis.fetch } = {}) {
  async function request(path, command, reviewedActor) {
    let response;
    try {
      response = await fetcher(path, { method: command ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
        redirect: 'manual', headers: { 'X-Coliving-Request': '1', ...(command ? { 'Content-Type': 'application/json', 'X-Coliving-Actor': reviewedActor } : {}) },
        ...(command ? { body: JSON.stringify(command) } : {}) });
    } catch { throw new SharedRepositoryError('Cannot reach the shared household. Your entries are kept. Check your connection and retry.'); }
    if (response.type === 'opaqueredirect' || response.status === 401 || response.status === 302) {
      throw new SharedRepositoryError('Your sign-in expired. Sign in again to continue; your unfinished forms are kept on this device.', 'UNAUTHENTICATED', 401);
    }
    let body;
    try { body = await response.json(); }
    catch { throw new SharedRepositoryError('The server did not confirm this request. Your entries are kept. Reload or sign in again before retrying.', 'RESPONSE', response.status); }
    if (!response.ok) throw new SharedRepositoryError(body?.error || 'The shared household could not save this change.', body?.code || (response.status === 409 ? 'CONFLICT' : response.status === 403 ? 'FORBIDDEN' : 'SERVER'), response.status);
    return body;
  }
  return {
    load: async () => assertSharedSession(await request('/api/session')),
    commit: async (reviewedActor, command) => {
      if (typeof reviewedActor !== 'string' || !reviewedActor) throw new SharedRepositoryError('Reload your signed-in household before submitting. Your unfinished forms are kept.', 'SESSION_CHANGED', 409);
      const { actor, actorId, userId, identity, ...safeCommand } = command;
      return assertSharedSession(await request('/api/commands', safeCommand, reviewedActor));
    },
    backup: () => request('/api/backup'),
  };
}
