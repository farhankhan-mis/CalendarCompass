// Makes two small requests to the Supabase project so it is not paused for being quiet.
// Run by .github/workflows/keepalive.yml. It uses only the public address and publishable key
// from config.js, signs in to nothing, and reads no one's data (row-level security refuses it).
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './config.js';

if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) { console.log('Sync is not set up. Nothing to do.'); process.exit(0); }
const headers = { apikey: SUPABASE_PUBLISHABLE_KEY };
let failed = false;
for (const [name, path] of [['database', '/rest/v1/tasks?select=uid&limit=1'], ['accounts', '/auth/v1/settings']]) {
  try {
    const response = await fetch(SUPABASE_URL + path, { headers, signal: AbortSignal.timeout(20000) });
    // "Not allowed" is the expected answer from the database: it still means the project is awake.
    const awake = response.status < 500;
    console.log(`${name}: ${response.status} ${awake ? 'awake' : 'NOT ANSWERING'}`);
    if (!awake) failed = true;
  } catch (error) {
    console.log(`${name}: no answer (${error.name})`);
    failed = true;
  }
}
if (failed) { console.log('The project may be paused. Sign in at supabase.com and choose Restore project.'); process.exit(1); }
