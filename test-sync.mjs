import assert from 'node:assert/strict';
import { emptyState, mergeImport, setDeleted, updateMeta, LEGACY_TIMESTAMP } from './planner.js';
import { emptySyncState, normalizeSyncState, pendingRows, runSync, taskToRow } from './sync-core.js';
import { ApiError, OfflineError, checkConfig, createClient } from './supabase-client.js';
import { checkNewPassword, timesLeaked, weakness } from './password-check.js';
import { createHash } from 'node:crypto';
const suffixOf = async text => createHash('sha1').update(text).digest('hex').toUpperCase().slice(5);

// --- A stand-in for the database that follows the same rules as supabase/schema.sql ---
function fakeServer() {
  let clock = Date.parse('2026-12-05T12:00:00.000Z');
  const tables = { tasks: new Map(), task_meta: new Map() };
  const calls = { pull: 0, upsert: 0 };
  let failNextUpsert = false;
  const api = {
    async pull(table, columns, after, limit) {
      calls.pull += 1;
      return [...tables[table].values()]
        .filter(row => !after?.at || row.synced_at > after.at || (after.uid != null && row.synced_at === after.at && row.uid > after.uid))
        .sort((a, b) => a.synced_at.localeCompare(b.synced_at) || a.uid.localeCompare(b.uid))
        .slice(0, limit)
        .map(row => Object.fromEntries(columns.map(column => [column, row[column]])));
    },
    async upsert(table, rows) {
      calls.upsert += 1;
      if (failNextUpsert) { failNextUpsert = false; throw new OfflineError(); }
      clock += 1000; // every row in one request shares a timestamp, the hardest case for paging
      for (const row of rows) {
        const old = tables[table].get(row.uid);
        if (old && Date.parse(row.updated_at) <= Date.parse(old.updated_at)) continue; // newest wins
        tables[table].set(row.uid, { ...row, synced_at: new Date(clock).toISOString() });
      }
    }
  };
  return { api, tables, calls, failOnce() { failNextUpsert = true; } };
}

const device = () => ({ state: emptyState(), sync: emptySyncState() });
const sync = (d, server) => runSync(d.state, d.sync, server.api);
const item = (uid, day, extra = {}) => ({ uid, title: `Task ${uid}`, course: 'BIO 1', description: 'private details', url: 'https://canvas.example.edu/' + uid, due: new Date(Date.UTC(2026, 11, day, 17)).toISOString(), ...extra });
const importInto = (d, items, at) => { d.state.tasks = mergeImport(d.state.tasks, items, at).tasks; };
const view = d => ({
  tasks: d.state.tasks.map(({ description, ...rest }) => rest),
  meta: d.state.meta
});

// --- First sync uploads, a second device downloads -----------------------------
{
  const server = fakeServer(), phone = device(), laptop = device();
  importInto(phone, [item('a', 10), item('b', 8)], '2026-12-05T10:00:00.000Z');
  updateMeta(phone.state.meta, 'a', { completed: true, notes: 'done early' }, '2026-12-05T10:05:00.000Z');

  assert.deepEqual(await sync(phone, server), { pulled: 0, pushed: 3 });
  assert.equal(server.tables.tasks.size, 2);
  assert.ok(!('description' in server.tables.tasks.get('a')), 'descriptions are never uploaded');
  assert.deepEqual(await sync(phone, server), { pulled: 0, pushed: 0 }, 'nothing to do the second time');

  assert.deepEqual(await sync(laptop, server), { pulled: 3, pushed: 0 });
  assert.deepEqual(view(laptop), view(phone), 'second device matches the first');
  assert.deepEqual(laptop.state.tasks.map(t => t.uid), ['b', 'a'], 'still sorted by due date');
  assert.equal(laptop.state.tasks[0].description, '', 'description stays only where it was imported');

  // --- Independent edits on each device both survive ---------------------------
  updateMeta(laptop.state.meta, 'b', { completed: true }, '2026-12-05T11:00:00.000Z');
  updateMeta(phone.state.meta, 'a', { notes: 'check rubric' }, '2026-12-05T11:01:00.000Z');
  await sync(laptop, server); await sync(phone, server); await sync(laptop, server);
  assert.deepEqual(view(laptop), view(phone));
  assert.equal(phone.state.meta.b.completed, true);
  assert.equal(laptop.state.meta.a.notes, 'check rubric');
  assert.equal(laptop.state.meta.a.completed, true);

  // --- Same record edited on both: the newer edit wins everywhere -------------
  updateMeta(phone.state.meta, 'a', { effort: 30 }, '2026-12-05T12:00:00.000Z');   // older
  updateMeta(laptop.state.meta, 'a', { effort: 120 }, '2026-12-05T12:30:00.000Z'); // newer
  await sync(laptop, server);
  await sync(phone, server); // the stale phone must not overwrite the laptop
  assert.equal(server.tables.task_meta.get('a').effort, 120);
  assert.equal(phone.state.meta.a.effort, 120);
  await sync(laptop, server);
  assert.deepEqual(view(laptop), view(phone));

  // Reverse order: the stale device syncs first, the newer one second.
  updateMeta(phone.state.meta, 'b', { notes: 'old' }, '2026-12-05T13:00:00.000Z');
  updateMeta(laptop.state.meta, 'b', { notes: 'new' }, '2026-12-05T13:30:00.000Z');
  await sync(phone, server); await sync(laptop, server); await sync(phone, server);
  assert.equal(phone.state.meta.b.notes, 'new');
  assert.deepEqual(view(laptop), view(phone));

  // --- Removing an assignment travels, and re-importing does not undo it -------
  setDeleted(laptop.state.tasks, 'b', true, '2026-12-05T14:00:00.000Z');
  await sync(laptop, server); await sync(phone, server);
  assert.equal(phone.state.tasks.find(t => t.uid === 'b').deleted, true);
  importInto(phone, [item('b', 8)], '2026-12-05T15:00:00.000Z');
  await sync(phone, server); await sync(laptop, server);
  assert.equal(laptop.state.tasks.find(t => t.uid === 'b').deleted, true);

  // --- A dropped connection loses nothing ---------------------------------------
  updateMeta(phone.state.meta, 'a', { notes: 'written offline' }, '2026-12-05T16:00:00.000Z');
  server.failOnce();
  const report = { pulled: 0, pushed: 0 };
  await assert.rejects(runSync(phone.state, phone.sync, server.api, report), OfflineError);
  assert.equal(pendingRows(phone.state, phone.sync).task_meta.length, 1, 'the edit is still queued');
  await sync(phone, server); await sync(laptop, server);
  assert.equal(laptop.state.meta.a.notes, 'written offline');
}

// --- Data saved before timestamps existed: both devices settle on one copy ----
{
  const server = fakeServer(), one = device(), two = device();
  one.state.tasks = [{ ...item('x', 9), updatedAt: LEGACY_TIMESTAMP, deleted: false }];
  two.state.tasks = [{ ...item('x', 9), updatedAt: LEGACY_TIMESTAMP, deleted: false }];
  one.state.meta.x = { completed: true, effort: 60, notes: '', updatedAt: LEGACY_TIMESTAMP };
  two.state.meta.x = { completed: false, effort: 90, notes: '', updatedAt: LEGACY_TIMESTAMP };
  await sync(one, server); await sync(two, server); await sync(one, server);
  assert.deepEqual(two.state.meta.x, one.state.meta.x, 'a tie is settled by whichever copy reached the server first');
  assert.equal(two.state.meta.x.completed, true);
  // A real edit afterwards beats legacy data.
  updateMeta(two.state.meta, 'x', { completed: false }, '2026-12-05T09:00:00.000Z');
  await sync(two, server); await sync(one, server);
  assert.equal(one.state.meta.x.completed, false);
}

// --- Large calendars: paging must not skip rows that share a timestamp --------
{
  const server = fakeServer(), big = device(), fresh = device();
  importInto(big, Array.from({ length: 1234 }, (_, i) => item(`n${String(i).padStart(4, '0')}`, 1 + (i % 28))), '2026-12-05T10:00:00.000Z');
  assert.equal((await sync(big, server)).pushed, 1234);
  assert.equal((await sync(fresh, server)).pulled, 1234);
  assert.equal(fresh.state.tasks.length, 1234);
  assert.deepEqual(await sync(fresh, server), { pulled: 0, pushed: 0 });
}

// --- Rows are clamped to what the database accepts ----------------------------
assert.equal(taskToRow({ ...item('long', 1), title: 'x'.repeat(900), updatedAt: 'T', deleted: false }).title.length, 500);
assert.deepEqual(normalizeSyncState('garbage'), emptySyncState());
assert.deepEqual(normalizeSyncState({ userId: 'u', known: { tasks: { a: 't' } } }).known, { tasks: { a: 't' }, task_meta: {} });

// --- Configuration safety ------------------------------------------------------
const jwt = role => `aaa.${Buffer.from(JSON.stringify({ role })).toString('base64url')}.sig`;
assert.deepEqual(checkConfig('', ''), { ok: false, reason: 'missing' });
assert.deepEqual(checkConfig('https://abc.supabase.co', 'sb_secret_123'), { ok: false, reason: 'secret-key' });
assert.deepEqual(checkConfig('https://abc.supabase.co', jwt('service_role')), { ok: false, reason: 'secret-key' });
assert.deepEqual(checkConfig('http://abc.supabase.co', 'sb_publishable_1'), { ok: false, reason: 'bad-url' });
assert.deepEqual(checkConfig('not a url', 'sb_publishable_1'), { ok: false, reason: 'bad-url' });
assert.deepEqual(checkConfig('https://abc.supabase.co/', 'sb_publishable_1'), { ok: true, url: 'https://abc.supabase.co' });
assert.equal(checkConfig('https://abc.supabase.co', jwt('anon')).ok, true);
assert.equal(checkConfig('http://localhost:54321', 'sb_publishable_1').ok, true);

// --- HTTP client ---------------------------------------------------------------
function memoryStorage() {
  const data = new Map();
  return { getItem: k => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k), data };
}
function fakeFetch(handler) {
  const requests = [];
  const fetch = async (url, init) => {
    const request = { url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined };
    requests.push(request);
    const { status = 200, json = null } = (await handler(request)) || {};
    return { ok: status >= 200 && status < 300, status, text: async () => (json === null ? '' : JSON.stringify(json)) };
  };
  return { fetch, requests };
}
const sessionJson = (token, expiresAt) => ({ access_token: token, refresh_token: `r-${token}`, expires_at: expiresAt, user: { id: 'user-1', email: 'student@example.edu' } });
const KEY = 'sb_publishable_test';
{
  let nowMs = 1_000_000_000_000;
  const storage = memoryStorage();
  const net = fakeFetch(request => {
    if (request.url.includes('/auth/v1/verify')) return { json: sessionJson('t1', nowMs / 1000 + 3600) };
    if (request.url.includes('grant_type=refresh_token')) return { json: sessionJson('t2', nowMs / 1000 + 3600) };
    if (request.url.includes('/rest/v1/')) return request.method === 'GET' ? { json: [] } : { status: 201 };
    return { json: {} };
  });
  const client = createClient({ url: 'https://abc.supabase.co', key: KEY, fetch: net.fetch, storage, now: () => nowMs });

  await client.sendCode('student@example.edu', 'https://app.example/');
  assert.equal(net.requests[0].url, 'https://abc.supabase.co/auth/v1/otp?redirect_to=https%3A%2F%2Fapp.example%2F');
  assert.deepEqual(net.requests[0].body, { email: 'student@example.edu', create_user: false }, 'the email path never creates accounts');
  assert.equal(net.requests[0].headers.apikey, KEY);
  assert.equal(net.requests[0].headers.Authorization, undefined, 'no bearer token before sign-in');

  assert.deepEqual(await client.verifyCode('student@example.edu', '123456'), { id: 'user-1', email: 'student@example.edu' });
  assert.deepEqual(net.requests[1].body, { type: 'email', email: 'student@example.edu', token: '123456' });
  assert.ok(storage.getItem('canvas-compass-auth').includes('r-t1'), 'session is kept for the next visit');

  await client.pull('tasks', ['uid', 'synced_at'], { at: '2026-12-05T12:00:00.000Z' }, 500);
  let url = new URL(net.requests.at(-1).url);
  assert.equal(url.pathname, '/rest/v1/tasks');
  assert.equal(url.searchParams.get('synced_at'), 'gt.2026-12-05T12:00:00.000Z');
  assert.equal(url.searchParams.get('order'), 'synced_at.asc,uid.asc');
  assert.equal(net.requests.at(-1).headers.Authorization, 'Bearer t1');

  await client.pull('tasks', ['uid'], { at: '2026-12-05T12:00:00.123456+00:00', uid: 'a "quoted", (uid)' }, 500);
  url = new URL(net.requests.at(-1).url);
  assert.equal(url.searchParams.get('or'),
    '(synced_at.gt."2026-12-05T12:00:00.123456+00:00",and(synced_at.eq."2026-12-05T12:00:00.123456+00:00",uid.gt."a \\"quoted\\", (uid)"))');

  await client.upsert('task_meta', [{ uid: 'a' }]);
  assert.equal(net.requests.at(-1).url, 'https://abc.supabase.co/rest/v1/task_meta?on_conflict=user_id,uid');
  assert.equal(net.requests.at(-1).headers.Prefer, 'resolution=merge-duplicates,return=minimal');

  // An expiring token is refreshed once, even when two requests start together.
  nowMs += 3590 * 1000;
  await Promise.all([client.pull('tasks', ['uid'], null, 1), client.pull('task_meta', ['uid'], null, 1)]);
  assert.equal(net.requests.filter(r => r.url.includes('grant_type=refresh_token')).length, 1);
  assert.equal(net.requests.at(-1).headers.Authorization, 'Bearer t2');

  await client.removeAll('tasks');
  assert.equal(net.requests.at(-1).method, 'DELETE');
  assert.ok(net.requests.at(-1).url.endsWith('/rest/v1/tasks?user_id=eq.user-1'));

  {
    // Deleting the account calls the database function and signs out locally.
    const delStorage = memoryStorage();
    delStorage.setItem('canvas-compass-auth', JSON.stringify({ accessToken: 'tok', refreshToken: 'r', expiresAt: 4_000_000_000, user: { id: 'u', email: 'e' } }));
    const delNet = fakeFetch(() => ({ status: 204 }));
    const delClient = createClient({ url: 'https://abc.supabase.co', key: KEY, fetch: delNet.fetch, storage: delStorage });
    await delClient.deleteAccount();
    assert.equal(delNet.requests[0].url, 'https://abc.supabase.co/rest/v1/rpc/delete_my_account');
    assert.equal(delNet.requests[0].method, 'POST');
    assert.equal(delNet.requests[0].headers.Authorization, 'Bearer tok');
    assert.equal(delClient.user, null);
    assert.equal(delStorage.getItem('canvas-compass-auth'), null);
  }

  // A second client on the same storage starts signed in.
  assert.equal(createClient({ url: 'https://abc.supabase.co', key: KEY, fetch: net.fetch, storage }).user.email, 'student@example.edu');
  await client.signOut();
  assert.equal(client.user, null);
  assert.equal(storage.getItem('canvas-compass-auth'), null);
}
{
  // A rejected session signs the device out; being offline does not.
  const storage = memoryStorage();
  storage.setItem('canvas-compass-auth', JSON.stringify({ accessToken: 'old', refreshToken: 'r', expiresAt: 4_000_000_000, user: { id: 'u', email: 'e' } }));
  let mode = 'offline';
  const fetch = async () => {
    if (mode === 'offline') throw new TypeError('Failed to fetch');
    return { ok: false, status: 401, text: async () => JSON.stringify({ message: 'JWT expired' }) };
  };
  const client = createClient({ url: 'https://abc.supabase.co', key: KEY, fetch, storage });
  await assert.rejects(client.pull('tasks', ['uid'], null, 1), OfflineError);
  assert.ok(client.user, 'still signed in after a network failure');
  mode = 'rejected';
  await assert.rejects(client.pull('tasks', ['uid'], null, 1), error => error instanceof ApiError && error.status === 401);
  assert.equal(client.user, null);
}
{
  // Sign-in by emailed link.
  const storage = memoryStorage();
  const net = fakeFetch(() => ({ json: { id: 'user-9', email: 'link@example.edu' } }));
  const client = createClient({ url: 'https://abc.supabase.co', key: KEY, fetch: net.fetch, storage });
  assert.equal(await client.completeFromHash('#nothing=here'), null);
  // Pasted link: only the token and type are used, and they go to this project.
  await assert.rejects(client.verifyLink('hello'), /does not look like/);
  await assert.rejects(client.verifyLink('https://abc.supabase.co/auth/v1/verify?type=magiclink'), /does not look like/);
  await assert.rejects(client.completeFromHash('#error=access_denied&error_description=Email+link+is+invalid'), /Email link is invalid/);
  assert.deepEqual(await client.completeFromHash('#access_token=AT&refresh_token=RT&expires_in=3600&token_type=bearer'), { id: 'user-9', email: 'link@example.edu' });
  assert.equal(net.requests[0].headers.Authorization, 'Bearer AT');
  {
    const linkNet = fakeFetch(() => ({ json: sessionJson('t-link', 4_000_000_000) }));
    const linkClient = createClient({ url: 'https://abc.supabase.co', key: KEY, fetch: linkNet.fetch, storage: memoryStorage() });
    await linkClient.verifyLink(' https://abc.supabase.co/auth/v1/verify?token=HASH123&type=signup&redirect_to=https://evil.example/ ');
    assert.equal(linkNet.requests[0].url, 'https://abc.supabase.co/auth/v1/verify');
    assert.deepEqual(linkNet.requests[0].body, { type: 'signup', token_hash: 'HASH123' });
    assert.equal(linkClient.user.email, 'student@example.edu');
  }
}

{
  // Email and password sign-in.
  const net = fakeFetch(request => {
    if (request.url.endsWith('/auth/v1/signup')) return request.body.email === 'pending@example.edu' ? { json: { id: 'u', email: request.body.email } } : { json: sessionJson('t-new', 4_000_000_000) };
    if (request.url.includes('grant_type=password')) return request.body.password === 'correct horse' ? { json: sessionJson('t-pw', 4_000_000_000) } : { status: 400, json: { msg: 'Invalid login credentials' } };
    return { json: {} };
  });
  const storage = memoryStorage();
  const client = createClient({ url: 'https://abc.supabase.co', key: KEY, fetch: net.fetch, storage });
  await assert.rejects(client.signIn('student@example.edu', 'wrong'), error => error instanceof ApiError && error.status === 400);
  assert.equal(client.user, null);
  assert.equal((await client.signIn('student@example.edu', 'correct horse')).email, 'student@example.edu');
  assert.equal(net.requests.at(-1).url, 'https://abc.supabase.co/auth/v1/token?grant_type=password');
  assert.deepEqual(net.requests.at(-1).body, { email: 'student@example.edu', password: 'correct horse' });
  assert.ok(!storage.getItem('canvas-compass-auth').includes('correct horse'), 'the password is never stored');

  await client.setPassword('another secret');
  assert.equal(net.requests.at(-1).method, 'PUT');
  assert.equal(net.requests.at(-1).url, 'https://abc.supabase.co/auth/v1/user');
  assert.equal(net.requests.at(-1).headers.Authorization, 'Bearer t-pw');

  const fresh = createClient({ url: 'https://abc.supabase.co', key: KEY, fetch: net.fetch, storage: memoryStorage() });
  assert.equal((await fresh.signUp('new@example.edu', 'long enough')).id, 'user-1');
  await assert.rejects(fresh.signUp('pending@example.edu', 'long enough'), /email confirmation/);
}

// --- Which import a task came from travels between devices ---------------------------
{
  const server = fakeServer();
  const phone = device(), laptop = device();
  phone.state.tasks = mergeImport([], [item('s1', 9)], '2026-12-05T10:00:00.000Z').tasks;
  await sync(phone, server);
  await sync(laptop, server);
  assert.equal(laptop.state.tasks[0].source, '2026-12-05T10:00:00.000Z');

  // A database without the source column: sync carries on and local knowledge is kept.
  const old = fakeServer();
  const strict = {
    async pull(table, columns, after, limit) {
      if (columns.includes('source')) throw new ApiError('column tasks.source does not exist', 400);
      return old.api.pull(table, columns, after, limit);
    },
    async upsert(table, rows) {
      assert.ok(rows.every(row => !('source' in row)), 'source is not sent to a database that lacks it');
      return old.api.upsert(table, rows);
    }
  };
  const tablet = device(), desk = device();
  tablet.state.tasks = mergeImport([], [item('s2', 9)], '2026-12-05T11:00:00.000Z').tasks;
  await runSync(tablet.state, tablet.sync, strict);
  assert.equal(old.tables.tasks.size, 1);
  assert.equal(tablet.state.tasks[0].source, '2026-12-05T11:00:00.000Z');
  await runSync(desk.state, desk.sync, strict);
  assert.equal(desk.state.tasks[0].source, '');
  await runSync(tablet.state, tablet.sync, strict);
  assert.equal(tablet.state.tasks[0].source, '2026-12-05T11:00:00.000Z', 'a pull without the column does not erase it');
  assert.equal(normalizeSyncState(JSON.parse(JSON.stringify(tablet.sync))).taskTier, undefined, 'the fallback is retried after a restart');
}

// --- Two-step sign-in ------------------------------------------------------------
{
  const token = aal => `h.${Buffer.from(JSON.stringify({ aal })).toString('base64url')}.s`;
  const user = verified => ({ id: 'user-1', email: 'student@example.edu', factors: verified ? [{ id: 'f1', factor_type: 'totp', status: 'verified' }] : [{ id: 'old', factor_type: 'totp', status: 'unverified' }] });
  let enrolled = false;
  const storage = memoryStorage();
  const net = fakeFetch(request => {
    const path = new URL(request.url).pathname + new URL(request.url).search;
    if (path.includes('grant_type=password')) return { json: { access_token: token('aal1'), refresh_token: 'r1', expires_in: 3600, user: user(enrolled) } };
    if (path === '/auth/v1/user') return { json: user(enrolled) };
    if (path === '/auth/v1/factors' && request.method === 'POST') return { json: { id: 'f1', type: 'totp', totp: { qr_code: '<svg/>', secret: 'ABC', uri: 'otpauth://totp/x' } } };
    if (path === '/auth/v1/factors/f1/challenge') return { json: { id: 'c1' } };
    if (path === '/auth/v1/factors/f1/verify') {
      if (request.body.code !== '123456') return { status: 422, json: { msg: 'Invalid TOTP code entered' } };
      enrolled = true;
      return { json: { access_token: token('aal2'), refresh_token: 'r2', expires_in: 3600, user: user(true) } };
    }
    return { status: 204 };
  });
  const client = createClient({ url: 'https://abc.supabase.co', key: KEY, fetch: net.fetch, storage });

  // An account without two-step is fully signed in by its password.
  await client.signIn('student@example.edu', 'a long password');
  assert.equal(client.twoStep, false);
  assert.equal(client.needsCode, false);

  // Switching it on: stale attempts are cleared, then a wrong code changes nothing.
  const setup = await client.startTwoStep();
  assert.deepEqual(setup, { factorId: 'f1', qr: '<svg/>', secret: 'ABC', uri: 'otpauth://totp/x' });
  assert.ok(net.requests.some(r => r.method === 'DELETE' && r.url.endsWith('/auth/v1/factors/old')));
  assert.deepEqual(net.requests.at(-1).body, { factor_type: 'totp', friendly_name: 'Authenticator app', issuer: 'Calendar Compass' });
  await assert.rejects(client.checkTwoStep('000000', setup.factorId), ApiError);
  assert.equal(client.twoStep, false);
  await client.checkTwoStep('123456', setup.factorId);
  assert.deepEqual(net.requests.at(-1).body, { challenge_id: 'c1', code: '123456' });
  assert.equal(client.twoStep, true);
  assert.equal(client.needsCode, false);

  // The next password sign-in is only half done until the code is entered.
  const second = createClient({ url: 'https://abc.supabase.co', key: KEY, fetch: net.fetch, storage: memoryStorage() });
  await second.signIn('student@example.edu', 'a long password');
  assert.equal(second.needsCode, true);
  await second.checkTwoStep('123456');
  assert.equal(second.needsCode, false);

  await client.removeTwoStep();
  assert.equal(net.requests.at(-1).method, 'DELETE');
  assert.ok(net.requests.at(-1).url.endsWith('/auth/v1/factors/f1'));
  assert.equal(client.twoStep, false);

  await client.signOutEverywhere();
  assert.ok(net.requests.at(-1).url.endsWith('/auth/v1/logout?scope=global'));
  assert.equal(client.user, null);
}

// --- Password rules ----------------------------------------------------------------
{
  assert.match(weakness('short', 'a@b.c'), /at least 12/);
  assert.match(weakness('aaaaaaaaaaaaaa', 'a@b.c'), /repeats/);
  assert.match(weakness('farhan-is-great-99', 'Farhan@example.edu'), /email name/);
  assert.equal(weakness('correct horse battery', 'farhan@example.edu'), '');

  // SHA-1("password") = 5BAA6 1E4C9B93F3F0682250B6CF8331B7EE68FD8
  const seen = [];
  const leakList = async url => { seen.push(url); return { ok: true, text: async () => '0018A45C4D1DEF81644B54AB7F969B88D65:1\r\n1E4C9B93F3F0682250B6CF8331B7EE68FD8:9545824\r\n' }; };
  assert.equal(await timesLeaked('password', { fetch: leakList }), 9545824);
  assert.deepEqual(seen, ['https://api.pwnedpasswords.com/range/5BAA6'], 'only the first five characters of the fingerprint are sent');
  assert.equal(await timesLeaked('correct horse battery', { fetch: leakList }), 0);
  assert.equal(await timesLeaked('password', { fetch: async () => { throw new Error('offline'); } }), 0, 'an unreachable list does not block sign-up');
  assert.match(await checkNewPassword('password', 'a@b.c', { fetch: leakList }), /at least 12/);
  assert.match(await checkNewPassword('passwordpassword', 'a@b.c', { fetch: async () => ({ ok: true, text: async () => `${await suffixOf('passwordpassword')}:3` }) }), /data leak/);
  assert.equal(await checkNewPassword('correct horse battery', 'a@b.c', { fetch: leakList }), '');
}

console.log('Sync tests passed.');

// A dropped or failed sign-up is tried once more; a refused one, or a data write, is not.
{
  const { connectionMessage } = await import('./supabase-client.js');
  const make = answers => {
    let calls = 0;
    const fetch = async () => { const next = answers[Math.min(calls++, answers.length - 1)]; if (next === 'down') throw new TypeError('Failed to fetch'); return next(); };
    const store = new Map();
    const storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) };
    return { client: createClient({ url: 'https://abc.supabase.co', key: 'sb_publishable_x', fetch, storage, wait: async () => {} }), calls: () => calls };
  };
  const reply = (status, body) => () => new Response(JSON.stringify(body), { status });
  const good = reply(200, { access_token: 'a.b.c', refresh_token: 'r', expires_in: 3600, user: { id: 'u', email: 'a@b.c' } });
  for (const first of ['down', reply(526, {})]) {
    const t = make([first, good]);
    assert.equal((await t.client.signUp('a@b.c', 'x')).email, 'a@b.c');
    assert.equal(t.calls(), 2);
  }
  const dead = make(['down']);
  await assert.rejects(dead.client.signUp('a@b.c', 'x'), OfflineError);
  assert.equal(dead.calls(), 2);
  const refused = make([reply(422, { msg: 'exists' })]);
  await assert.rejects(refused.client.signUp('a@b.c', 'x'), ApiError);
  assert.equal(refused.calls(), 1);
  const write = make([good, 'down']);
  await write.client.signIn('a@b.c', 'x');
  await assert.rejects(write.client.insert('feedback', {}), OfflineError);
  assert.equal(write.calls(), 2);
  assert.match(connectionMessage(false), /offline/);
  assert.doesNotMatch(connectionMessage(true), /offline/);
  console.log('Connection tests passed.');
}
