/**
 * Portable, NONCRYPTOGRAPHIC diagnostic fingerprint over JSON UTF-16 code units.
 * Two FNV-1a 32-bit passes (forward/reverse); never an identity/security proof,
 * cache key, strategy input, score, or substitute for host/file SHA-256 binding.
 */
export function traceFingerprint(value: unknown): string {
  const text = JSON.stringify(value);
  if (text === undefined) throw new Error('Trace fingerprint requires a JSON-serializable value');
  let forward = 0x811c9dc5;
  let reverse = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    forward = Math.imul(forward ^ text.charCodeAt(index), 0x01000193) >>> 0;
    reverse = Math.imul(reverse ^ text.charCodeAt(text.length - 1 - index), 0x01000193) >>> 0;
  }
  return 'trace-fnv1a32x2-utf16:' + forward.toString(16).padStart(8, '0') + reverse.toString(16).padStart(8, '0');
}
