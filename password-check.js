// Password rules for new passwords. Signing in with an existing password is never blocked here.

export const MIN_PASSWORD = 12;
const BREACH_URL = 'https://api.pwnedpasswords.com/range/';

/** Returns a sentence describing what is wrong with the password, or '' if it is acceptable. */
export function weakness(password, email = '') {
  if (password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters. A few unrelated words work well.`;
  if (new Set(password).size < 5) return 'That password repeats the same few characters. Mix it up.';
  const name = email.split('@')[0].toLowerCase();
  if (name.length >= 4 && password.toLowerCase().includes(name)) return 'Do not use your email name in the password.';
  return '';
}

/**
 * Asks the Have I Been Pwned list whether this password has appeared in a known leak.
 * Only the first 5 characters of the password's SHA-1 fingerprint are sent, so neither
 * the password nor its full fingerprint leaves the device. Returns the number of times
 * it was seen (0 = not found). If the list cannot be reached, returns 0.
 */
export async function timesLeaked(password, { fetch: fetchFn = (...args) => globalThis.fetch(...args), subtle = globalThis.crypto?.subtle } = {}) {
  try {
    const digest = await subtle.digest('SHA-1', new TextEncoder().encode(password));
    const hex = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
    const response = await fetchFn(BREACH_URL + hex.slice(0, 5), { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return 0;
    for (const line of (await response.text()).split('\n')) {
      const [suffix, count] = line.trim().split(':');
      if (suffix === hex.slice(5)) return Number(count) || 1;
    }
    return 0;
  } catch {
    return 0;
  }
}

/** Full check for a new password: the local rules, then the leaked-password list. */
export async function checkNewPassword(password, email, options) {
  const problem = weakness(password, email);
  if (problem) return problem;
  if (await timesLeaked(password, options)) return 'That password has appeared in a known data leak, so attackers try it first. Choose a different one.';
  return '';
}
