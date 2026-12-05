// Optional cross-device sync. Leave both values empty to keep the app fully local.
//
// From the Supabase dashboard (Project Settings > API), paste:
//   - the Project URL, e.g. https://abcdefgh.supabase.co
//   - the PUBLISHABLE key (starts with "sb_publishable_"; older projects call it the "anon" key)
//
// These two values are designed to be public: row-level security is what protects the data.
// NEVER paste the secret / service_role key, your database password, or a Canvas feed URL here.
// The app refuses to start sync if it detects a secret key.

export const SUPABASE_URL = 'https://gmrgcnbtvktelglqcnjr.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_0AKSQxZFnHDYlCdl4Ey5NA_xad04Cus';
