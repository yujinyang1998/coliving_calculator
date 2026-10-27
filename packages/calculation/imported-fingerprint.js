const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const canonical = value => Array.isArray(value) ? value.map(canonical) : object(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
// Local change detection only, not authentication or a cryptographic signature.
export function importedFingerprint(value) {
  // The same FNV-1a 64-bit value, using two exact 32-bit limbs. Multiplying
  // BigInts once per character made validating saved history costly in the
  // free Worker CPU budget. lo * 435 stays safely below Number's 53-bit limit.
  let high = 0xcbf29ce4, low = 0x84222325;
  const serialized = JSON.stringify(canonical(value));
  for (let index = 0; index < serialized.length; index++) {
    const codePoint = serialized.codePointAt(index); if (codePoint > 0xffff) index++;
    low = (low ^ codePoint) >>> 0;
    const product = low * 0x1b3;
    high = (Math.imul(high, 0x1b3) + Math.floor(product / 0x100000000) + ((low << 8) >>> 0)) >>> 0;
    low = product >>> 0;
  }
  return `import-v1-${high.toString(16).padStart(8, '0')}${low.toString(16).padStart(8, '0')}`;
}
