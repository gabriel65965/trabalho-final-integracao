const { createClient } = require('@supabase/supabase-js');
require('dotenv').config({ quiet: true });

const url = process.env.SUPABASE_URL || process.env.URL_PROJ || process.env.URL_API;
const key = process.env.SUPABASE_KEY || process.env.API_KEY;

module.exports = createClient(url, key, {
  auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false }
});
