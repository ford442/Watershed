/** A river's number: short enough to read out to a friend. */
export const SEED_MAX = 999_999;

export const randomSeed = (): number => 1 + (crypto.getRandomValues(new Uint32Array(1))[0]! % SEED_MAX);

/** What was typed, as a river's number; null when it is not one. */
export function parseSeed(text: string): number | null {
  const digits = text.trim();
  if (!/^\d{1,6}$/.test(digits)) return null;
  return Number(digits);
}
