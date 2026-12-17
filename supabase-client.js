// Minimal Supabase client: email-code sign-in and the three database calls sync needs.
// It talks to Supabase's public HTTP endpoints directly, so the app has no dependencies.

const SESSION_KEY = 'canvas-compass-auth';

export class ApiError extends Error {
  constructor(message, status) { super(message); this.name = 'ApiError'; this.status = status; }
}
export class OfflineError extends Error {
  constructor() { super('Network unavailable'); this.name = 'OfflineError'; }
}
/**
 * What to tell someone when the account server gave no usable answer. A failed request looks the
 * same to the browser whether the device is offline, something blocks the address, or the server
 * is down, so only say "offline" when the device itself says so.
 */
export function connectionMessage(online = globalThis.navigator?.onLine) {
  return online === false
    ? 'You appear to be offline. Try again when you have a connection.'
    : 'The account server could not be reached. Your internet may be fine: it can be a short outage, or this Wi-Fi or an ad blocker getting in the way. Wait a few minutes or try mobile data. Everything on this device is safe.';
}

function isSecretKey(key) {
  if (key.startsWith('sb_secret_')) return true;
  const parts = key.split('.');
  if (parts.length !== 3) return false;
  try {
    // Legacy keys are tokens whose payload names their role; only "anon" belongs in a browser.
    return JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'))).role !== 'anon';
  } catch {
    return false;
  }
}

/** Validates config.js. Sync stays off unless this returns { ok: true }. */
export function checkConfig(url, key) {
  if (!url || !key) return { ok: false, reason: 'missing' };
  if (isSecretKey(key)) return { ok: false, reason: 'secret-key' };
  let parsed;
  try { parsed = new URL(url); } catch { return { ok: false, reason: 'bad-url' }; }
  const local = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(local && parsed.protocol === 'http:')) return { ok: false, reason: 'bad-url' };
  return { ok: true, url: parsed.origin };
}

// PostgREST needs values containing reserved characters wrapped in double quotes.
const quote = value => `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

export function createClient({ url, key, fetch: fetchFn = (...args) => globalThis.fetch(...args), storage, now = Date.now, wait = ms => new Promise(done => setTimeout(done, ms)) }) {
  let session = null;
  let refreshing = null;
  try { session = JSON.parse(storage.getItem(SESSION_KEY)); } catch { session = null; }

  // How strongly the access token was obtained: "aal2" once an authenticator code was checked.
  function assurance(token) {
    try {
      return JSON.parse(atob(String(token).split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).aal || null;
    } catch {
      return null;
    }
  }
  const confirmedFactor = user => (user?.factors || []).find(f => f.factor_type === 'totp' && f.status === 'verified')?.id || null;

  function store(data, user = data.user) {
    session = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: Number(data.expires_at) || Math.floor(now() / 1000) + Number(data.expires_in || 3600),
      user: { id: user.id, email: user.email },
      // Set when the account has two-step sign-in switched on.
      factorId: confirmedFactor(user),
      aal: assurance(data.access_token)
    };
    storage.setItem(SESSION_KEY, JSON.stringify(session));
  }
  function clear() { session = null; storage.removeItem(SESSION_KEY); }

  /** With `retry`, a request that got no answer or a server error is tried once more. Only for requests that are safe to repeat. */
  async function call(path, { retry = false, ...options } = {}) {
    try {
      return await callOnce(path, options);
    } catch (error) {
      if (!retry || !(error instanceof OfflineError || error.status >= 500)) throw error;
      await wait(1500);
      return callOnce(path, options);
    }
  }
  async function callOnce(path, { method = 'GET', body, token, headers = {} } = {}) {
    let response;
    try {
      response = await fetchFn(`${url}${path}`, {
        method,
        headers: {
          apikey: key,
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...headers
        },
        body: body !== undefined ? JSON.stringify(body) : undefined
      });
    } catch {
      throw new OfflineError();
    }
    const text = await response.text();
    let data = null;
    if (text) { try { data = JSON.parse(text); } catch { data = null; } }
    if (!response.ok) {
      throw new ApiError(data?.msg || data?.message || data?.error_description || `Request failed (${response.status})`, response.status);
    }
    return data;
  }

  async function refresh() {
    try {
      store(await call('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: session.refreshToken } }));
    } catch (error) {
      // A rejected refresh token means the sign-in is over; a network or server hiccup does not.
      if (error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 429) {
        clear();
        throw new ApiError('Your sign-in has expired.', 401);
      }
      throw error;
    }
  }

  async function accessToken() {
    if (!session) throw new ApiError('Not signed in.', 401);
    if (session.expiresAt - now() / 1000 <= 60) {
      refreshing ||= refresh().finally(() => { refreshing = null; });
      await refreshing;
    }
    return session.accessToken;
  }

  async function authed(path, options) {
    const token = await accessToken();
    try {
      return await call(path, { ...options, token });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) clear();
      throw error;
    }
  }

  return {
    get user() { return session?.user || null; },
    /** True when the account has two-step sign-in switched on. */
    get twoStep() { return Boolean(session?.factorId); },
    /** True when the password was accepted but the authenticator code is still owed. */
    get needsCode() { return Boolean(session?.factorId) && session.aal !== 'aal2'; },

    /**
     * Starts switching two-step sign-in on. Returns what the authenticator app needs:
     * a QR picture (SVG text), the same secret as text, and an otpauth: link.
     */
    async startTwoStep() {
      const user = await authed('/auth/v1/user');
      // Clear out earlier attempts that were never finished.
      for (const factor of user?.factors || []) {
        if (factor.status !== 'verified') await authed(`/auth/v1/factors/${factor.id}`, { method: 'DELETE' });
      }
      const data = await authed('/auth/v1/factors', { method: 'POST', body: { factor_type: 'totp', friendly_name: 'Authenticator app', issuer: 'Calendar Compass' } });
      return { factorId: data.id, qr: data.totp?.qr_code || '', secret: data.totp?.secret || '', uri: data.totp?.uri || '' };
    },

    /** Checks a 6-digit authenticator code; finishes setup or finishes a sign-in. */
    async checkTwoStep(code, factorId = session?.factorId) {
      if (!factorId) throw new ApiError('Two-step sign-in is not set up.', 400);
      const challenge = await authed(`/auth/v1/factors/${factorId}/challenge`, { method: 'POST', body: {} });
      store(await authed(`/auth/v1/factors/${factorId}/verify`, { method: 'POST', body: { challenge_id: challenge.id, code } }));
      return session.user;
    },

    /** Switches two-step sign-in off. */
    async removeTwoStep() {
      await authed(`/auth/v1/factors/${session.factorId}`, { method: 'DELETE' });
      session.factorId = null;
      storage.setItem(SESSION_KEY, JSON.stringify(session));
    },

    /** Signs this account out on every device, including this one. */
    async signOutEverywhere() {
      await authed('/auth/v1/logout?scope=global', { method: 'POST' });
      clear();
    },

    /** Signs in with email and password. No email is sent. */
    async signIn(email, password) {
      store(await call('/auth/v1/token?grant_type=password', { method: 'POST', retry: true, body: { email, password } }));
      return session.user;
    },

    /** Creates an account with email and password and signs in. */
    async signUp(email, password) {
      const data = await call('/auth/v1/signup', { method: 'POST', retry: true, body: { email, password } });
      if (!data?.access_token) {
        // Supabase answers without a session when it wants the address confirmed by email first.
        throw new ApiError('The account needs email confirmation. In Supabase, turn off "Confirm email" for the Email provider, then sign in here.', 409);
      }
      store(data);
      return session.user;
    },

    /** Sets or changes the password of the signed-in account. */
    setPassword(password) {
      return authed('/auth/v1/user', { method: 'PUT', body: { password } });
    },

    /** Emails a one-time code (and sign-in link) to an existing account. Never creates one. */
    sendCode(email, redirectTo) {
      const query = redirectTo ? `?redirect_to=${encodeURIComponent(redirectTo)}` : '';
      return call(`/auth/v1/otp${query}`, { method: 'POST', body: { email, create_user: false } });
    },

    async verifyCode(email, code) {
      store(await call('/auth/v1/verify', { method: 'POST', body: { type: 'email', email, token: code } }));
      return session.user;
    },

    /**
     * Signs in with the link from the email, pasted as text. Used where opening the link
     * would land in a different browser than the installed app (iPhone home-screen apps).
     * Only the one-time token is read from the link; it is sent to this project and nowhere else.
     */
    async verifyLink(link) {
      let params;
      try { params = new URL(String(link).trim()).searchParams; } catch { params = null; }
      const tokenHash = params?.get('token') || params?.get('token_hash');
      if (!tokenHash) throw new ApiError('That does not look like the sign-in link from the email.', 400);
      store(await call('/auth/v1/verify', { method: 'POST', body: { type: params.get('type') || 'magiclink', token_hash: tokenHash } }));
      return session.user;
    },

    /** Completes sign-in when the emailed link was opened instead of typing the code. */
    async completeFromHash(hash) {
      const params = new URLSearchParams(String(hash || '').replace(/^#/, ''));
      if (params.get('error_description')) throw new ApiError(params.get('error_description'), 400);
      if (!params.get('access_token') || !params.get('refresh_token')) return null;
      const data = Object.fromEntries(params);
      store(data, await call('/auth/v1/user', { token: data.access_token }));
      return session.user;
    },

    async signOut() {
      const token = session?.accessToken;
      clear();
      if (token) { try { await call('/auth/v1/logout?scope=local', { method: 'POST', token }); } catch { /* already signed out locally */ } }
    },

    /** Rows stored after the given position, oldest first. `after` is { at, uid } or { at } or null. */
    pull(table, columns, after, limit) {
      const params = new URLSearchParams({ select: columns.join(','), order: 'synced_at.asc,uid.asc', limit: String(limit) });
      if (after?.at && after.uid != null) {
        params.set('or', `(synced_at.gt.${quote(after.at)},and(synced_at.eq.${quote(after.at)},uid.gt.${quote(after.uid)}))`);
      } else if (after?.at) {
        params.set('synced_at', `gt.${after.at}`);
      }
      return authed(`/rest/v1/${table}?${params}`);
    },

    /** Inserts or updates rows; the database keeps whichever copy of each row is newer. */
    upsert(table, rows) {
      return authed(`/rest/v1/${table}?on_conflict=user_id,uid`, {
        method: 'POST', body: rows, headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }
      });
    },

    /** Adds one row. Used for feedback, which an account may add but never read back. */
    insert(table, row) {
      return authed(`/rest/v1/${table}`, { method: 'POST', body: row, headers: { Prefer: 'return=minimal' } });
    },

    /** Deletes every row this account owns in the table. */
    async removeAll(table) {
      const userId = session?.user.id;
      if (!userId) throw new ApiError('Not signed in.', 401);
      return authed(`/rest/v1/${table}?user_id=eq.${userId}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
    },

    /** Deletes the signed-in account itself; the database removes its rows with it. */
    async deleteAccount() {
      await authed('/rest/v1/rpc/delete_my_account', { method: 'POST', body: {} });
      clear();
    }
  };
}
