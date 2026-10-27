// All timing state belongs to one request. Labels and descriptions are fixed;
// identities, queries, tokens and business values never enter response headers.
const labels = ['app', 'auth', 'firebase_account', 'repo_identity', 'd1', 'projection', 'serialization'];
const inclusive = new Set(['app', 'auth', 'repo_identity']);

export function createServerTiming({ now = () => performance.now() } = {}) {
  const durations = new Map();
  function start(label) {
    if (!labels.includes(label)) throw new Error('Unknown server timing label.');
    const began = now(); let finished = false;
    return () => {
      if (finished) return;
      finished = true;
      const duration = now() - began;
      const total = (durations.get(label) || 0) + duration;
      if (Number.isFinite(duration) && duration >= 0 && Number.isFinite(total)) durations.set(label, total);
    };
  }
  return {
    start,
    async measure(label, operation) {
      const finish = start(label);
      try { return await operation(); } finally { finish(); }
    },
    sync(label, operation) {
      const finish = start(label);
      try { return operation(); } finally { finish(); }
    },
    header() {
      return labels.filter(label => durations.has(label)).map(label => `${label};dur=${durations.get(label).toFixed(2)}${inclusive.has(label) ? ';desc="inclusive"' : ''}`).join(', ');
    },
  };
}
