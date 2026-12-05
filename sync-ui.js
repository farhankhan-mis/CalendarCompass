// Optional sync: the sign-in dialog, the status line, and when to run a sync.
// If config.js is empty this module does nothing and the app stays fully local.

import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './config.js';
import { ApiError, OfflineError, checkConfig, createClient } from './supabase-client.js';
import { emptySyncState, normalizeSyncState, runSync } from './sync-core.js';

const SYNC_KEY = 'canvas-compass-sync';
const LOCAL_STATUS = 'Private · stored on this device';
const MIN_PASSWORD = 8;
const $ = selector => document.querySelector(selector);

const DISABLED = { signedIn: () => false, localChanged() {}, async forgetDevice() {} };

export function initSync({ state, persist, render }) {
  const config = checkConfig(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
  if (!config.ok) {
    if (config.reason === 'secret-key') $('#privacyStatus').textContent = 'Sync is off: config.js contains a secret key. Remove it and use the publishable key.';
    if (config.reason === 'bad-url') $('#privacyStatus').textContent = 'Sync is off: the project URL in config.js is not valid.';
    return DISABLED;
  }

  const client = createClient({ url: config.url, key: SUPABASE_PUBLISHABLE_KEY, storage: localStorage });
  let sync = loadSyncState();
  let running = false, queued = false, timer = null, pendingEmail = '';

  function loadSyncState() {
    try { return normalizeSyncState(JSON.parse(localStorage.getItem(SYNC_KEY))); }
    catch { return emptySyncState(); }
  }
  function saveSyncState() {
    try { localStorage.setItem(SYNC_KEY, JSON.stringify(sync)); } catch { /* retried on the next sync */ }
  }

  function setStatus(text) { $('#privacyStatus').textContent = text; }
  function message(text = '') { $('#syncMessage').textContent = text; }
  function explain(error) {
    if (error instanceof OfflineError) return 'You appear to be offline. Try again when you have a connection.';
    if (error instanceof ApiError && error.status === 429) return 'Too many attempts. Wait a minute and try again.';
    return error?.message || 'Something went wrong. Please try again.';
  }
  function lastSyncedText() {
    return sync.lastSyncedAt
      ? `Last synced ${new Date(sync.lastSyncedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`
      : 'Not synced yet';
  }

  function refreshUi() {
    const user = client.user;
    $('#syncButton').textContent = user ? 'Sync' : 'Sync devices';
    $('#syncSignedOut').hidden = Boolean(user);
    $('#syncSignedIn').hidden = !user;
    if (user) { $('#syncEmail').textContent = user.email; $('#syncDetail').textContent = lastSyncedText(); }
  }
  function showEmailStep() {
    $('#passwordForm').hidden = false; $('#codeForm').hidden = true; $('#codeInput').value = '';
  }

  async function syncNow() {
    if (!client.user) return;
    if (running) { queued = true; return; }
    running = true;
    setStatus('Syncing…');
    const report = { pulled: 0, pushed: 0 };
    try {
      await runSync(state, sync, client, report);
      setStatus('Synced across your devices');
    } catch (error) {
      if (error instanceof OfflineError) setStatus('Offline · changes are saved on this device');
      else if (error instanceof ApiError && error.status === 401) setStatus('Signed out · sign in again to sync');
      else { setStatus('Sync problem · changes are saved on this device'); console.error('Canvas Compass sync failed:', error); }
    } finally {
      // Keep whatever was merged, even if the connection dropped partway through.
      if (report.pulled) { persist(); render(); }
      saveSyncState();
      running = false;
      refreshUi();
      if (queued) { queued = false; syncNow(); }
    }
  }

  async function afterSignIn(user) {
    if (sync.userId && sync.userId !== user.id) {
      const merge = confirm(`This device was last synced with a different account. Merge the assignments on this device into ${user.email}?`);
      if (!merge) { await client.signOut(); refreshUi(); setStatus(LOCAL_STATUS); message('Signed out. Nothing was changed.'); return; }
      sync = emptySyncState();
    }
    sync.userId = user.id;
    saveSyncState();
    pendingEmail = '';
    showEmailStep();
    refreshUi();
    message('Signed in. Syncing this device…');
    await syncNow();
    message('');
    $('#syncDetail').textContent = lastSyncedText();
  }

  $('#syncButton').hidden = false;
  $('#syncButton').addEventListener('click', () => { message(''); refreshUi(); $('#syncDialog').showModal(); });
  $('#syncClose').addEventListener('click', () => $('#syncDialog').close());

  // Email and password: nothing is emailed, so it works inside installed phone apps
  // and is not subject to the email sending limit.
  $('#passwordForm').addEventListener('submit', async event => {
    event.preventDefault();
    message('Signing in…');
    try {
      const user = await client.signIn($('#emailInput').value.trim(), $('#passwordInput').value);
      $('#passwordInput').value = '';
      await afterSignIn(user);
    } catch (error) {
      message(error instanceof ApiError && error.status === 400 ? 'That email or password is not right.' : explain(error));
    }
  });
  $('#createAccount').addEventListener('click', async () => {
    if (!$('#passwordForm').reportValidity()) return;
    const password = $('#passwordInput').value;
    if (password.length < MIN_PASSWORD) { message(`Choose a password of at least ${MIN_PASSWORD} characters.`); return; }
    message('Creating your account…');
    try {
      const user = await client.signUp($('#emailInput').value.trim(), password);
      $('#passwordInput').value = '';
      await afterSignIn(user);
    } catch (error) {
      message(error instanceof ApiError && error.status === 422
        ? 'An account with this email may already exist. Sign in, or use the emailed link below and then set a password.'
        : explain(error));
    }
  });

  // Fallback and password recovery: a one-time link or code by email.
  $('#useEmailLink').addEventListener('click', async () => {
    const email = $('#emailInput').value.trim();
    if (!email || !$('#emailInput').checkValidity()) { message('Enter your email address first.'); return; }
    message('Sending…');
    try {
      await client.sendCode(email, location.origin + location.pathname);
      pendingEmail = email;
      $('#passwordForm').hidden = true; $('#codeForm').hidden = false;
      message(`We sent a sign-in email to ${email}. It can take a minute to arrive.`);
      $('#codeInput').focus();
    } catch (error) {
      message(error instanceof ApiError && error.status !== 429
        ? 'A sign-in email could not be sent to this address. Ask the person who invited you to reset your account.'
        : explain(error));
    }
  });

  $('#codeForm').addEventListener('submit', async event => {
    event.preventDefault();
    message('Checking…');
    try {
      const entry = $('#codeInput').value.trim();
      const user = entry.toLowerCase().startsWith('http')
        ? await client.verifyLink(entry)
        : await client.verifyCode(pendingEmail, entry.split(' ').join(''));
      await afterSignIn(user);
    } catch (error) {
      message(error instanceof ApiError && error.status !== 429 ? 'That code or link is wrong, already used, or expired. Request a new email and try again.' : explain(error));
    }
  });
  $('#changeEmail').addEventListener('click', () => { showEmailStep(); message(''); });

  $('#setPasswordForm').addEventListener('submit', async event => {
    event.preventDefault();
    const password = $('#newPasswordInput').value;
    if (password.length < MIN_PASSWORD) { message(`Choose a password of at least ${MIN_PASSWORD} characters.`); return; }
    message('Saving…');
    try {
      await client.setPassword(password);
      $('#newPasswordInput').value = '';
      message('Password saved. Use it with your email to sign in on your other devices.');
    } catch (error) { message(explain(error)); }
  });

  $('#syncNow').addEventListener('click', async () => {
    message('Syncing…'); await syncNow(); message(''); $('#syncDetail').textContent = lastSyncedText();
  });
  $('#signOutButton').addEventListener('click', async () => {
    await client.signOut(); refreshUi(); setStatus(LOCAL_STATUS);
    message('Signed out. Your assignments are still on this device.');
  });
  $('#deleteCloudButton').addEventListener('click', async () => {
    if (!confirm('Delete your account and everything it has synced? This cannot be undone. Assignments on this device are kept. Other devices keep their own copies until you reset them.')) return;
    message('Deleting…');
    try {
      let accountRemoved = true;
      try {
        await client.deleteAccount();
      } catch (error) {
        // Older database without the delete-account function: erase the data and sign out.
        if (!(error instanceof ApiError && error.status === 404)) throw error;
        accountRemoved = false;
        await client.removeAll('task_meta');
        await client.removeAll('tasks');
        await client.signOut();
      }
      sync = emptySyncState(); saveSyncState(); refreshUi(); setStatus(LOCAL_STATUS);
      message(accountRemoved
        ? 'Your account and synced data were deleted.'
        : 'Your synced data was deleted and you are signed out. Ask the person who runs this app to remove the login itself.');
    } catch (error) { message(explain(error)); }
  });

  window.addEventListener('online', syncNow);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncNow(); });

  refreshUi();
  // Finish a sign-in started from the emailed link, then remove the tokens from the address bar.
  if (location.hash.includes('access_token=') || location.hash.includes('error_description=')) {
    const hash = location.hash;
    history.replaceState(null, '', location.pathname + location.search);
    client.completeFromHash(hash)
      .then(user => user && afterSignIn(user))
      .catch(error => { $('#syncDialog').showModal(); message(explain(error)); });
  } else if (client.user) {
    syncNow();
  }

  return {
    signedIn: () => Boolean(client.user),
    /** Called after every local save; uploads shortly afterwards. */
    localChanged() {
      if (!client.user) return;
      clearTimeout(timer);
      timer = setTimeout(syncNow, 1500);
    },
    /** Signs out and forgets this device's sync bookkeeping (used by Reset data). */
    async forgetDevice() {
      clearTimeout(timer);
      await client.signOut();
      localStorage.removeItem(SYNC_KEY);
    }
  };
}
