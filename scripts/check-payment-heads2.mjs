import { createClient } from '@supabase/supabase-js';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const env = Object.fromEntries(
  readFileSync(resolve('workers/dark-store-ppi/.env'), 'utf8').split('\n')
    .filter(l => l.includes('=') && !l.startsWith('#'))
    .map(l => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
);
const db = createClient('https://uimajyffojydenqsegjv.supabase.co', env.SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });

// No filters - just see what's there
const r = await db.from('payment_heads').select('id,name,company_id,final_approval_role_ids').limit(10);
console.log('error:', r.error?.message);
console.log('count:', r.data?.length);
console.log('data:', JSON.stringify(r.data?.slice(0, 3), null, 2));

// Also check with the company ID
const COMPANY_ID = '43866344-b550-4e8a-9a2d-9d23f3d8a997';
const r2 = await db.from('payment_heads').select('id,name,company_id,final_approval_role_ids').eq('company_id', COMPANY_ID).limit(10);
console.log('\nWith company filter - count:', r2.data?.length, 'error:', r2.error?.message);
