/** Small process-local optimization for pure functions. Keys and values are
 * exact serialized content, never revision numbers or change-detection hashes.
 * UTF-16 sizing conservatively bounds the retained string storage. */
export function createExactValueCache({ maxEntries = 64, maxBytes = 1024 * 1024 } = {}) {
  const entries = new Map(); let bytes = 0;
  return {
    get(key) {
      const entry = entries.get(key);
      if (entry === undefined) return undefined;
      entries.delete(key); entries.set(key, entry);
      return entry.value;
    },
    set(key, value) {
      if (typeof key !== 'string' || typeof value !== 'string') throw new TypeError('Exact cache accepts serialized strings only');
      const previous = entries.get(key);
      if (previous) { entries.delete(key); bytes -= previous.size; }
      const size = 2 * (key.length + value.length);
      if (size > maxBytes || maxEntries < 1) return;
      while (entries.size >= maxEntries || bytes + size > maxBytes) {
        const oldest = entries.keys().next().value;
        bytes -= entries.get(oldest).size; entries.delete(oldest);
      }
      entries.set(key, { value, size }); bytes += size;
    },
  };
}
