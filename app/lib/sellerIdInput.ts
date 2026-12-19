/** Verkäufernummer aus einem Request-Body: Zahl oder Ziffern-String. null, wenn keine Zahl darin steht. */
export function parseSellerId(value: unknown): number | null {
  const num = typeof value === 'string' ? parseInt(value, 10) : (value as number);
  return typeof num === 'number' && !isNaN(num) ? num : null;
}
