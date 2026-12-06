const path = require('node:path');
const { createClient } = require('@supabase/supabase-js');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

module.exports = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: (url, opcoes) => fetch(url, { ...opcoes, signal: AbortSignal.timeout(4000) }) }
});
