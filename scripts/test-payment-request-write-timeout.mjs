process.on('uncaughtException', e => { console.error(e.message, e.where ?? '', e.internalQuery ?? ''); process.exit(1); });
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const db = new PGlite();
await db.exec(`
create role anon; create role authenticated; create role service_role bypassrls;
create table payment_requests(
  id uuid primary key,
  company_id uuid not null,
  status text,
  approval_status text,
  amount numeric,
  payment_mode text,
  payment_portal text,
  payment_reference text,
  bank_account_no text,
  ifsc text,
  account_holder_name text,
  beneficiary_account_no text,
  beneficiary_account_number text,
  beneficiary_ifsc text,
  beneficiary_account_holder text,
  contact_no text,
  email text,
  remarks text,
  details jsonb,
  updated_at timestamptz,
  source_system text,
  adhoc_work_date date,
  adhoc_workforce_id uuid,
  adhoc_payout_policy text,
  adhoc_shipment_id uuid,
  adhoc_provider_employee_id text,
  adhoc_da_name text,
  delivery_performer_mode text,
  delivery_work_date date,
  delivery_shipment_id uuid,
  delivery_provider_employee_id text,
  delivery_performer_workforce_id uuid,
  delivery_performer_name text,
  delivery_identity_confirmed boolean default false
);
`);

const migration = readFileSync(new URL('../supabase/migrations/20261227102000_payment_request_write_timeout.sql', import.meta.url), 'utf8');
await db.exec(migration);
await db.exec(migration);

const company = '00000000-0000-0000-0000-000000000001';
const request = '00000000-0000-0000-0000-000000000002';
await db.query(
  `insert into payment_requests(id, company_id, status, approval_status) values ($1,$2,'draft','DRAFT')`,
  [request, company]
);

const promoted = await db.query(
  `select public.promote_payment_request_draft($1,$2,'PENDING') as id`,
  [company, request]
);
assert.equal(promoted.rows[0].id, request);
const afterPromote = await db.query(`select status, approval_status from payment_requests where id=$1`, [request]);
assert.equal(afterPromote.rows[0].status, 'pending');
assert.equal(afterPromote.rows[0].approval_status, 'PENDING');

const again = await db.query(
  `select public.promote_payment_request_draft($1,$2,'PENDING') as id`,
  [company, request]
);
assert.equal(again.rows[0].id, request);

await assert.rejects(
  db.query(`select public.save_payment_request_details($1,$2,$3::jsonb)`, [company, request, JSON.stringify({ utr_cin: 'x' })]),
  /unsupported field/
);

await db.query(
  `select public.save_payment_request_details($1,$2,$3::jsonb)`,
  [company, request, JSON.stringify({
    amount: 600,
    payment_mode: 'account_transfer',
    bank_account_no: '123456789012',
    ifsc: 'HDFC0001234',
    account_holder_name: 'TEST HOLDER',
    status: 'approved',
    approval_status: 'APPROVED'
  })]
);
const saved = await db.query(`select amount, bank_account_no, status from payment_requests where id=$1`, [request]);
assert.equal(Number(saved.rows[0].amount), 600);
assert.equal(saved.rows[0].bank_account_no, '123456789012');
assert.equal(saved.rows[0].status, 'approved');

await db.exec('set role authenticated');
await assert.rejects(db.query(`select public.promote_payment_request_draft($1,$2,'PENDING')`, [company, request]), /permission denied/);
await db.exec('reset role');

console.log('PASS: payment request write timeout migration applied twice; promote, save, retry and grants');
await db.close();
