// Passphrase strength hint for the encrypted key file. A rough entropy estimate (character pool × length,
// penalised for repeats and common patterns) — a hint, not a guarantee.

export type Strength = 0 | 1 | 2 | 3 | 4;

export interface StrengthResult {
  score: Strength;
  label: string;
  bits: number;
}

const LABELS = ["Too short", "Weak", "Fair", "Good", "Strong"] as const;
const COMMON = /^(password|haslo|hasło|qwerty|123456|admin|letmein|welcome|zaq1|abc)/i;

export function passphraseStrength(p: string, minLength = 8): StrengthResult {
  if (p.length < minLength) return { score: 0, label: LABELS[0], bits: 0 };
  let pool = 0;
  if (/[a-z]/.test(p)) pool += 26;
  if (/[A-Z]/.test(p)) pool += 26;
  if (/[0-9]/.test(p)) pool += 10;
  if (/[^a-zA-Z0-9]/.test(p)) pool += 33;
  const unique = new Set(p).size;
  // Repeated characters add little: count length as somewhere between unique chars and full length.
  const effLen = Math.min(p.length, unique + (p.length - unique) * 0.3);
  let bits = effLen * Math.log2(Math.max(pool, 2));
  if (COMMON.test(p)) bits *= 0.4;
  if (/^(.)\1+$/.test(p)) bits = Math.min(bits, 10);
  // Space-separated words (passphrases) are stronger than the character pool suggests.
  const words = p
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 3).length;
  if (words >= 4) bits = Math.max(bits, words * 11);
  const score: Strength = bits < 36 ? 1 : bits < 60 ? 2 : bits < 80 ? 3 : 4;
  return { score, label: LABELS[score], bits: Math.round(bits) };
}
