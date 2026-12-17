// Optional sync: the sign-in dialog, the status line, and when to run a sync.
// If config.js is empty this module does nothing and the app stays fully local.

import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './config.js';
import { ApiError, OfflineError, checkConfig, connectionMessage, createClient } from './supabase-client.js';
import { emptySyncState, normalizeSyncState, runSync } from './sync-core.js';
import { checkNewPassword } from './password-check.js';

const SYNC_KEY = 'canvas-compass-sync';
const LOCAL_STATUS = 'Private · stored on this device';
const CODE_STATUS = 'Enter your sign-in code to sync';
const $ = selector => document.querySelector(selector);

const DISABLED = { available: false, signedIn: () => false, localChanged() {}, async forgetDevice() {}, async sendFeedback() { throw new Error('Sync is not set up.'); } };

// "Show" / "Hide" buttons beside password boxes. Works with sync switched off too.
function wireRevealButtons() {
  for (const button of document.querySelectorAll('[data-reveal]')) {
    button.addEventListener('click', () => {
      const input = document.getElementById(button.dataset.reveal);
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      button.textContent = show ? 'Hide' : 'Show';
      button.setAttribute('aria-pressed', String(show));
      input.focus();
    });
  }
}
function hidePasswords() {
  for (const button of document.querySelectorAll('[data-reveal]')) {
    document.getElementById(button.dataset.reveal).type = 'password';
    button.textContent = 'Show';
    button.setAttribute('aria-pressed', 'false');
  }
}

export function initSync({ state, persist, render }) {
  wireRevealButtons();
  const config = checkConfig(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
  if (!config.ok) {
    if (config.reason === 'secret-key') $('#privacyStatus').textContent = 'Sync is off: config.js contains a secret key. Remove it and use the publishable key.';
    if (config.reason === 'bad-url') $('#privacyStatus').textContent = 'Sync is off: the project URL in config.js is not valid.';
    return DISABLED;
  }

  const client = createClient({ url: config.url, key: SUPABASE_PUBLISHABLE_KEY, storage: localStorage });
  let sync = loadSyncState();
  let running = false, queued = false, timer = null, pendingEmail = '', setupFactor = null;

  // Signed in and, where the account uses two-step sign-in, past the code step.
  const ready = () => Boolean(client.user) && !client.needsCode;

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
    if (error instanceof OfflineError || error?.status >= 500) return connectionMessage();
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
    const waiting = Boolean(user) && client.needsCode;
    $('#syncButton').textContent = ready() ? 'My account' : 'Sign in';
    $('#syncSignedOut').hidden = Boolean(user);
    $('#syncTwoStep').hidden = !waiting;
    $('#syncSignedIn').hidden = !ready();
    if (waiting) $('#twoStepEmail').textContent = user.email;
    if (ready()) {
      $('#syncEmail').textContent = user.email;
      $('#syncDetail').textContent = lastSyncedText();
      const setting = Boolean(setupFactor);
      $('#twoStepOff').hidden = client.twoStep || setting;
      $('#twoStepSetup').hidden = !setting;
      $('#twoStepOn').hidden = !client.twoStep;
    }
  }
  function showEmailStep() {
    $('#passwordForm').hidden = false; $('#codeForm').hidden = true; $('#codeInput').value = '';
  }
  function endSetup() {
    setupFactor = null;
    $('#twoStepSetupCode').value = '';
    $('#twoStepQr').removeAttribute('src');
    $('#twoStepSecret').textContent = '';
    $('#twoStepLink').removeAttribute('href');
  }
  function signedOutUi(text) {
    endSetup(); refreshUi(); setStatus(LOCAL_STATUS); message(text);
  }

  async function syncNow() {
    if (!ready()) return;
    if (running) { queued = true; return; }
    running = true;
    setStatus('Syncing…');
    const report = { pulled: 0, pushed: 0 };
    try {
      await runSync(state, sync, client, report);
      setStatus('Synced across your devices');
    } catch (error) {
      if (error instanceof OfflineError) setStatus(`${navigator.onLine === false ? 'Offline' : 'Sync server not reachable'} · changes are saved on this device`);
      else if (error instanceof ApiError && error.status === 401) setStatus('Signed out · sign in again to sync');
      // Refused by the database: two-step sign-in was switched on from another device.
      else if (error instanceof ApiError && error.status === 403) setStatus('Sign out and in again to keep syncing');
      else { setStatus('Sync problem · changes are saved on this device'); console.error('Calendar Compass sync failed:', error); }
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
    hidePasswords();
    if (client.needsCode) {
      // The password was right; the account also wants the authenticator code.
      refreshUi();
      setStatus(CODE_STATUS);
      message('');
      if (!$('#syncDialog').open) $('#syncDialog').showModal();
      $('#twoStepCode').focus();
      return;
    }
    if (sync.userId && sync.userId !== user.id) {
      const merge = confirm(`This device was last synced with a different account. Merge the assignments on this device into ${user.email}?`);
      if (!merge) { await client.signOut(); signedOutUi('Signed out. Nothing was changed.'); return; }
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
  $('#syncDialog').addEventListener('close', hidePasswords);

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
    const email = $('#emailInput').value.trim();
    const password = $('#passwordInput').value;
    message('Checking your password…');
    const problem = await checkNewPassword(password, email);
    if (problem) { message(problem); return; }
    message('Creating your account…');
    try {
      const user = await client.signUp(email, password);
      $('#passwordInput').value = '';
      await afterSignIn(user);
    } catch (error) {
      message(error instanceof ApiError && error.status === 422
        ? 'An account with this email may already exist. Try signing in instead.'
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
        ? 'A sign-in email could not be sent to this address. Ask the person who shared Calendar Compass with you to reset your account.'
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

  // Second step of signing in, for accounts that switched it on.
  const digits = value => value.split(' ').join('').trim();
  $('#twoStepForm').addEventListener('submit', async event => {
    event.preventDefault();
    message('Checking…');
    try {
      const user = await client.checkTwoStep(digits($('#twoStepCode').value));
      $('#twoStepCode').value = '';
      await afterSignIn(user);
    } catch (error) {
      if (!client.user) { signedOutUi('Your sign-in expired. Sign in again.'); return; }
      message(error instanceof ApiError && error.status !== 429 ? 'That code is not right. Codes change every 30 seconds; enter the newest one.' : explain(error));
    }
  });
  $('#twoStepCancel').addEventListener('click', async () => {
    $('#twoStepCode').value = '';
    await client.signOut();
    signedOutUi('Signed out.');
  });

  $('#setPasswordForm').addEventListener('submit', async event => {
    event.preventDefault();
    const password = $('#newPasswordInput').value;
    message('Checking your password…');
    const problem = await checkNewPassword(password, client.user.email);
    if (problem) { message(problem); return; }
    message('Saving…');
    try {
      await client.setPassword(password);
      $('#newPasswordInput').value = '';
      hidePasswords();
      message('Password saved. Use it with your email to sign in on your other devices.');
    } catch (error) { message(explain(error)); }
  });

  // Two-step sign-in: switch on, confirm with a first code, switch off.
  $('#twoStepStart').addEventListener('click', async () => {
    message('Preparing…');
    try {
      const setup = await client.startTwoStep();
      setupFactor = setup.factorId;
      if (setup.qr) $('#twoStepQr').src = 'data:image/svg+xml;utf8,' + encodeURIComponent(setup.qr);
      $('#twoStepSecret').textContent = setup.secret;
      if (setup.uri.startsWith('otpauth://')) $('#twoStepLink').href = setup.uri;
      refreshUi();
      message('');
      $('#twoStepSetupCode').focus();
    } catch (error) { message(explain(error)); }
  });
  $('#twoStepSetup').addEventListener('submit', async event => {
    event.preventDefault();
    message('Checking…');
    try {
      await client.checkTwoStep(digits($('#twoStepSetupCode').value), setupFactor);
      endSetup(); refreshUi();
      message('Two-step sign-in is on. From now on, signing in asks for a code from your authenticator app.');
    } catch (error) {
      message(error instanceof ApiError && error.status !== 429 ? 'That code is not right. Enter the newest 6-digit code from the app.' : explain(error));
    }
  });
  $('#twoStepSetupCancel').addEventListener('click', () => { endSetup(); refreshUi(); message(''); });
  $('#twoStepRemove').addEventListener('click', async () => {
    if (!confirm('Turn off two-step sign-in? Your account will be protected by your password alone.')) return;
    message('Turning off…');
    try {
      await client.removeTwoStep();
      refreshUi();
      message('Two-step sign-in is off. You can remove Calendar Compass from your authenticator app.');
    } catch (error) { message(explain(error)); }
  });

  $('#syncNow').addEventListener('click', async () => {
    message('Syncing…'); await syncNow(); message(''); $('#syncDetail').textContent = lastSyncedText();
  });
  $('#signOutButton').addEventListener('click', async () => {
    await client.signOut();
    signedOutUi('Signed out. Your assignments are still on this device.');
  });
  $('#signOutAllButton').addEventListener('click', async () => {
    if (!confirm('Sign out on every device, including this one? Each device keeps its own copy of your assignments, and you can sign in again with your password.')) return;
    message('Signing out everywhere…');
    try {
      await client.signOutEverywhere();
      signedOutUi('Signed out on all devices. Other devices can take up to an hour to notice. If you think someone knows your password, sign in and change it now.');
    } catch (error) { message(explain(error)); }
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
      sync = emptySyncState(); saveSyncState();
      signedOutUi(accountRemoved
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
  } else if (client.user && client.needsCode) {
    setStatus(CODE_STATUS);
  } else if (client.user) {
    syncNow();
  }

  return {
    available: true,
    signedIn: () => ready(),
    /** Saves a feedback message for the person who runs this copy. Throws ApiError/OfflineError. */
    sendFeedback(row) { return client.insert('feedback', row); },
    /** Called after every local save; uploads shortly afterwards. */
    localChanged() {
      if (!ready()) return;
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
