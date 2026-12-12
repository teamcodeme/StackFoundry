/** Snapshot plain configuration data without reading inherited values or invoking accessors.
 * This is input validation, not a sandbox for hostile in-process JavaScript/proxies.
 */
export function readSelection(value: unknown, keys: readonly string[], label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value) ||
      (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    throw new Error('Invalid ' + label + ': expected plain object');
  }
  const result: Record<string, unknown> = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !keys.includes(key)) throw new Error('Unknown ' + label + ' field');
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) {
      throw new Error('Invalid ' + label + ' field');
    }
    result[key] = descriptor.value;
  }
  return result;
}
