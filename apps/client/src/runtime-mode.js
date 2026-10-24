// Production never falls back to the local simulated household. Explicitly
// enable this adapter in Vite development only when testing a shared backend.
export function usesSharedBackend(env = {}) {
  return env.DEV !== true || env.VITE_SHARED_BACKEND === 'true';
}

export function controlledCommand(type, fields, householdId, expectedRevision, commandId) {
  const { actor, actorId, userId, identity, ...inputs } = fields || {};
  return { ...inputs, type, householdId, expectedRevision, commandId };
}
