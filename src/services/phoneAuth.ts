/**
 * Converts Arabic/Persian numerals (٠-٩ / ۰-۹) to ASCII digits and strips non-digits.
 * Used for PIN inputs so Arabic mobile keyboards work cleanly without silently wiping input.
 */
export function normalizeAsciiDigits(raw: string): string {
  return String(raw || '')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[^0-9]/g, '');
}

/**
 * Normalizes any phone input (Arabic/Persian numerals, spaces, dashes, +, parentheses)
 * into clean ASCII digits suitable as a unique SaaS login username.
 */
export function normalizeLoginPhoneDigits(raw: string): string {
  let digits = normalizeAsciiDigits(raw);
  if (digits.startsWith('00') && digits.length > 8) {
    digits = digits.slice(2);
  }
  return digits;
}

/**
 * Returns true if the input looks like a phone number (6-15 digits and contains no '@' or letters).
 */
export function isPhoneLoginIdentifier(raw: string): boolean {
  const trimmed = String(raw || '').trim();
  if (!trimmed || trimmed.includes('@') || /[a-zA-Z\u0621-\u064A]/.test(trimmed)) {
    return false;
  }
  const digits = normalizeLoginPhoneDigits(trimmed);
  return digits.length >= 6 && digits.length <= 15;
}

/**
 * Deterministic internal email representation used with Supabase Auth
 * so any normal phone number works seamlessly without requiring paid SMS OTP.
 */
export function phoneDigitsToAuthEmail(rawPhone: string): string {
  const digits = normalizeLoginPhoneDigits(rawPhone);
  return `u${digits}@nuzumpos.app`;
}

const GCC_AND_EGYPT_DIAL_PREFIXES = ['966', '971', '965', '973', '974', '968', '962', '20'] as const;

/**
 * Returns an alternate normalized phone representation (e.g. `96655...` <-> `055...`)
 * so merchants who signed up with a local `05...` format can still log in if they enter `+9665...`
 * (and vice versa) without breaking existing `u<digits>@nuzumpos.app` auth emails.
 */
export function getAlternateLoginPhoneDigits(rawPhone: string): string[] {
  const primary = normalizeLoginPhoneDigits(rawPhone);
  if (!primary) return [];
  const alts = new Set<string>();

  for (const cc of GCC_AND_EGYPT_DIAL_PREFIXES) {
    if (primary.startsWith(cc) && primary.length >= cc.length + 7) {
      let rest = primary.slice(cc.length);
      if (rest.startsWith('0')) rest = rest.slice(1);
      if (rest.length >= 7) {
        alts.add(`0${rest}`);
        alts.add(`${cc}${rest}`);
      }
      break;
    }
  }

  // Local Saudi/UAE/Jordan 10-digit mobile starting with 05 -> try 9665... as fallback
  if (primary.startsWith('05') && primary.length === 10) {
    alts.add(`966${primary.slice(1)}`);
  }

  alts.delete(primary);
  return Array.from(alts);
}
