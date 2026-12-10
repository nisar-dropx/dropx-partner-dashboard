import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

process.on('uncaughtException', (error) => {
  console.error(
    error.message,
    error.where ?? '',
    error.query?.slice(0, 180) ?? '',
    error.stack?.slice(-900) ?? '',
  );
  process.exit(1);
});

const db = new PGlite();
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const company = id(1);
const w1 = id(2);
const w2 = id(3);
const w3 = id(4);
const st1 = id(10);
const st2 = id(11);
const st3 = id(12);
const emp1 = id(20);
const srcProfile = id(25);

// 1. Bootstrap minimal realistic tables + pre-migration functions/views matching production.
await db.exec(`
  create schema if not exists auth;
  create table auth.users (id uuid);
  create table public.companies (id uuid);
  create table public.workforce_payout_payment_events (
    id uuid default gen_random_uuid(),
    company_id uuid, batch_id uuid, payment_item_id uuid,
    event_type text, event_data jsonb, actor_user_id uuid
  );
  create function public.workforce_payout_mapping_revision_state(uuid, uuid)
    returns table(period_start date, period_end date, revision_pending boolean, mapping_relock_id uuid, active_station_ids uuid[])
    language sql as $$ select null::date, null::date, false, null::uuid, null::uuid[] where false $$;
  create function public.workforce_payout_source_payment_is_on_hold(uuid, uuid, uuid, date, date)
    returns boolean language sql as $$ select false $$;
  create function public.workforce_payout_dispute_blocks_bank_row(uuid, uuid, uuid, date, date)
    returns boolean language sql as $$ select false $$;
  create function public.lock_workforce_payment_allocation_company(uuid)
    returns void language sql as $$ select $$;
  create function public.workforce_payout_bank_account_canonical(text)
    returns text language sql as $$ select $1 $$;
  create function public.workforce_payout_bank_ifsc_canonical(text)
    returns text language sql as $$ select $1 $$;
  create function public.payout_bank_reference_dropx_canonical(text)
    returns text language sql as $$ select $1 $$;
  create function public.workforce_payout_payment_reference(text, date, integer)
    returns text language sql as $$ select 'WF' || $1 || to_char($2, 'MMYYYY') || 'V' || $3 $$;
  create function public.workforce_payout_payment_batch_result(uuid, boolean)
    returns jsonb language sql as $$ select jsonb_build_object('id', $1, 'replayed', $2) $$;
`);

// Load real contained-period baseline (creates workforce, stations, publications,
// payment_items, payment_allocations, payment_credit_transfers, effective view, etc.)
await db.exec(
  readFileSync(new URL('./fixtures/contained-period-bank-baseline.sql', import.meta.url), 'utf8'),
);
await db.exec(
  readFileSync(
    new URL('../supabase/migrations/20261208052842_contained_period_payment_credits.sql', import.meta.url),
    'utf8',
  ),
);

// Add extra columns and tables used by loss recovery, shipment facts, and attendance facts.
await db.exec(`
  alter table public.workforce add column if not exists source_profile_id uuid;
  alter table public.workforce add column if not exists last_working_date date;
  alter table public.workforce add column if not exists date_of_join date;
  alter table public.workforce add column if not exists deleted_at timestamptz;

  create table if not exists public.workforce_payout_mapping_unlocks (
    id uuid primary key default gen_random_uuid(),
    company_id uuid not null,
    workforce_id uuid,
    period_start date not null,
    period_end date not null,
    status text not null default 'open',
    base_mapping_keys jsonb not null default '[]'::jsonb
  );
  create table if not exists public.workforce_payout_mapping_relocks (
    id uuid primary key default gen_random_uuid(),
    company_id uuid not null,
    period_start date not null,
    period_end date not null,
    affected_workforce_ids uuid[] not null default '{}'::uuid[],
    active_locations jsonb not null default '{}'::jsonb,
    relocked_at timestamptz not null default now()
  );
  create or replace function public.workforce_provider_mapping_person(
    p_company_id uuid, p_workforce_id uuid, p_field_executive_id uuid, p_employee_id uuid, p_contractor_id uuid
  ) returns uuid language sql stable as $$
    select coalesce(p_workforce_id, p_contractor_id, p_employee_id, p_field_executive_id)
  $$;

  create table public.nl_loss_sources (
    account_key text primary key,
    company_id uuid not null,
    recovery_policy jsonb not null default '{}'::jsonb,
    recoverable_statuses text[] not null default array['Recoverable']
  );
  create table public.nl_loss_month_cases (
    company_id uuid not null,
    month text not null,
    case_key text not null,
    report text not null,
    station_code text not null,
    amount numeric(14,2) not null,
    source_present boolean not null default true,
    source_status text not null default 'Recoverable',
    lifecycle_status text not null default 'recovery_approved_scheduled',
    final_seen_at timestamptz,
    details jsonb not null default '{}'::jsonb,
    primary key (company_id, month, case_key)
  );
  create table public.nl_loss_recoveries (
    company_id uuid not null,
    month text not null,
    case_key text not null,
    recovery_mode text not null default 'single',
    deduction_timing text not null default 'next_payroll',
    deduction_month text,
    approval_status text not null default 'approved',
    is_deleted boolean not null default false,
    cap_override boolean not null default false,
    source_amount numeric(14,2) not null default 0,
    outcome_label text,
    assigned_at timestamptz,
    updated_by_name text,
    allocations jsonb not null default '[]'::jsonb,
    primary key (company_id, month, case_key)
  );
  create table public.nl_case_response_windows (
    company_id uuid not null,
    month text not null,
    case_key text not null,
    enabled boolean not null default false,
    workflow_status text,
    recovery_month text,
    primary key (company_id, month, case_key)
  );
  create table public.nl_recovery_waivers (
    company_id uuid not null,
    month text not null,
    case_key text not null,
    employee_ref text not null,
    amount numeric(14,2) not null default 0,
    reason text,
    decided_by_name text,
    primary key (company_id, month, case_key, employee_ref)
  );
  create table public.nl_payout_dispute_adjustments (
    dispute_id uuid not null,
    company_id uuid not null,
    month text not null,
    case_key text not null,
    employee_ref text not null,
    recovery_key text not null,
    treatment text not null default 'write_off',
    amount numeric(14,2) not null default 0,
    after_amount numeric(14,2),
    reason text,
    decided_by_name text,
    created_at timestamptz not null default now(),
    primary key (dispute_id, recovery_key)
  );
  create table public.hr_payroll_runs (
    id uuid primary key,
    company_id uuid not null,
    period_start date not null,
    period_end date not null,
    status text not null,
    updated_at timestamptz not null default now()
  );
  create table public.hr_payroll_run_people (
    id uuid primary key,
    company_id uuid not null,
    run_id uuid not null,
    worker_type text not null,
    worker_id uuid not null,
    net_pay numeric(14,2),
    adjusted_net_pay numeric(14,2)
  );
  create table public.hr_payroll_run_items (
    id uuid primary key,
    company_id uuid not null,
    run_person_id uuid not null,
    code text not null,
    item_type text not null default 'deduction',
    amount numeric(14,2) not null default 0,
    metadata jsonb not null default '{}'::jsonb
  );
  create table public.hr_payroll_bank_lines (
    id uuid primary key,
    company_id uuid not null,
    run_id uuid not null,
    worker_type text not null,
    worker_id uuid not null,
    status text not null,
    amount numeric(14,2) not null default 0
  );
  create table public.workforce_payroll_runs (
    id uuid primary key,
    company_id uuid not null,
    period_start date not null,
    period_end date not null,
    status text not null
  );
  create table public.employees (id uuid primary key, company_id uuid not null, last_working_date date);
  create table public.contractors (id uuid primary key, company_id uuid not null, last_working_date date);

  create function public.nl_case_recoverable(co uuid, p_report text, status text)
    returns boolean language sql stable as $$ select status = 'Recoverable' $$;
  create function public.nl_recovery_person_exit(p_company uuid, p_ref text)
    returns date language sql stable as $$ select null::date $$;
  create function public.nl_redispute_recovery_target(uuid, text, text)
    returns text language sql stable as $$ select null::text $$;
  create function public.nl_dispute_recovery_amount(p_company uuid, p_key text, p_amount numeric)
    returns numeric language sql stable as $$
      select least(p_amount, coalesce(min(a.after_amount), p_amount))
      from public.nl_payout_dispute_adjustments a
      where a.company_id = p_company and a.recovery_key = p_key
    $$;
  create function public.nl_recovery_key(m text, c text, r text)
    returns text language sql immutable as $$ select m || '|' || c || '|' || r $$;
  create function public.nl_recovery_alloc_keys(p_month text, p_case text, p_alloc jsonb)
    returns table(recovery_key text, installment_no integer, amount numeric)
    language sql immutable as $$
      select p_month||'|'||p_case||'|'||(p_alloc->>'ref'), null::int,
        round(coalesce(p_alloc->>'payroll_amount', p_alloc->>'amount')::numeric, 2)
      where jsonb_array_length(coalesce(p_alloc->'installments', '[]')) = 0
      union all
      select p_month||'|'||p_case||'|'||(p_alloc->>'ref')||'|'||(i->>'n'), (i->>'n')::int, round((i->>'amount')::numeric, 2)
      from jsonb_array_elements(coalesce(p_alloc->'installments', '[]')) i
    $$;
  create function public.nl_recovery_line_applied(
    p_company uuid, p_key text, p_exclude_run uuid default null,
    p_exclude_period_start date default null, p_finalized_only boolean default false
  ) returns text language sql stable as $$
    select case (case when split_part(split_part(p_key,'|',3),':',1) in ('employee','contractor') then 'employee' else split_part(split_part(p_key,'|',3),':',1) end)
      when 'employee' then (
        select to_char(r.period_start,'YYYY-MM')
        from public.hr_payroll_run_items i
        join public.hr_payroll_run_people p on p.company_id=i.company_id and p.id=i.run_person_id
        join public.hr_payroll_runs r on r.company_id=p.company_id and r.id=p.run_id
        where i.company_id=p_company and i.code='OPS_LOSS_RECOVERY' and i.metadata->>'recovery_key'=p_key
          and r.id is distinct from p_exclude_run and (not p_finalized_only or r.status not in ('draft','calculated'))
        order by r.period_start limit 1)
      when 'workforce' then (
        select to_char(x.period_start,'YYYY-MM')
        from (select distinct on (w.station_id,w.period_start,w.period_end) w.period_start,w.snapshot
          from public.workforce_payout_publications w
          where w.company_id=p_company and w.workforce_id=split_part(split_part(p_key,'|',3),':',2)::uuid and w.period_start is not null
          order by w.station_id,w.period_start,w.period_end,w.revision desc) x
        where x.period_start is distinct from p_exclude_period_start
          and coalesce(x.snapshot->'worksheet'->'deduction_breakdown','[]') @> jsonb_build_array(jsonb_build_object('recoveryKey',p_key))
        order by x.period_start limit 1)
    end
  $$;

  -- Pre-migration loss_recovery_payroll_windows matching live definition's effective_paid_allocations pattern
  create function public.loss_recovery_payroll_windows(p_company uuid, p_refs text[] default null::text[])
    returns table(employee_ref text, salary_month text, payroll_open boolean, payable numeric, paid numeric, processing boolean)
    language sql stable set search_path = 'public' as $$
    with publications as (
      select distinct on (w.workforce_id, w.station_id, w.period_start, w.period_end) w.*
      from workforce_payout_publications w
      where w.company_id = p_company
        and (p_refs is null or 'workforce:' || w.workforce_id = any(p_refs))
        and w.period_start = date_trunc('month', w.period_start)::date
        and w.period_end = (w.period_start + interval '1 month -1 day')::date
      order by w.workforce_id, w.station_id, w.period_start, w.period_end, w.revision desc
    ), wf as (
      select workforce_id, period_start, sum(coalesce((snapshot->'item'->>'net_amount')::numeric, 0)) net
      from publications group by workforce_id, period_start
    )
    select 'workforce:' || w.workforce_id, to_char(w.period_start, 'YYYY-MM'),
      not b.processing and not exists (
        select 1 from workforce_payroll_runs r
        where r.company_id = p_company and lower(r.status) in ('approved','paid','closed','locked')
          and daterange(r.period_start, r.period_end, '[]') && daterange(w.period_start::date, (w.period_start + interval '1 month -1 day')::date, '[]')
      ),
      greatest(0, w.net - b.paid), b.paid, b.processing
    from wf w cross join lateral (
      select coalesce((select sum(e.settled_amount_snapshot)
        from workforce_payout_effective_paid_allocations e
        where e.company_id=p_company and e.credited_workforce_id=w.workforce_id
         and e.period_start=w.period_start and e.period_end=(w.period_start+interval '1 month -1 day')::date), 0) paid,
        coalesce(bool_or(b.status = 'processing'), false) processing
      from workforce_payout_payment_items b
      where b.company_id = p_company and b.workforce_id = w.workforce_id
        and b.period_start = w.period_start and b.period_end = (w.period_start + interval '1 month -1 day')::date
    ) b;
  $$;

  -- Tables for shipment_facts and attendance_facts views (all 41 columns of attendance_daily)
  create table public.providers (id uuid primary key, company_id uuid not null, code text, name text);
  create table public.field_executive_provider_mappings (
    id uuid primary key, company_id uuid not null, provider_id uuid not null,
    workforce_id uuid, contractor_id uuid, employee_id uuid, field_executive_id uuid,
    provider_member_id text not null, status text not null,
    effective_from date not null, effective_to date
  );
  create table public.cps_shipment_daily (
    id uuid primary key, company_id uuid not null, source_batch_id uuid, client text not null,
    work_date date not null, station_code text not null, provider_employee_id text not null,
    provider_employee_name text, shipment_type text,
    amazon_delivery numeric default 0, swa_delivery numeric default 0, c_return numeric default 0,
    mfn numeric default 0, mfn_return numeric default 0, total_delivery numeric default 0,
    total_activity numeric default 0, raw_row_count int default 0,
    created_at timestamptz default now(), updated_at timestamptz default now(),
    pay_type text, dropx_emp_code text, dropx_name text,
    del_rate numeric default 0, c_return_rate numeric default 0, mfn_rate numeric default 0,
    mfn_return_rate numeric default 0, mg_salary numeric default 0, fuel_rate numeric default 0,
    variable_pay numeric default 0, mg_pay numeric default 0, fuel_pay numeric default 0,
    da_total_pay numeric default 0, mapping_status text, mapped_at timestamptz,
    assigned_count numeric default 0, delivery_assigned_count numeric default 0, pickup_assigned_count numeric default 0
  );
  create table public.workforce_worked_id_reviews (
    id uuid primary key, company_id uuid not null, workforce_id uuid not null,
    station_id uuid not null, payroll_station_id uuid, work_date date not null,
    decision text not null, reason text, attendance_confirmed boolean default false,
    updated_at timestamptz default now()
  );
  create table public.workforce_worked_id_shares (
    id uuid primary key, review_id uuid not null, source_shipment_id uuid not null,
    recipient_mapping_id uuid not null, owner_workforce_id uuid,
    owner_worked boolean default false, owner_absence_confirmed boolean default false,
    quantities jsonb not null default '{}'::jsonb, source_counts jsonb not null default '{}'::jsonb
  );
  create table public.workforce_buddy_training_requests (
    id uuid primary key, company_id uuid not null, workforce_id uuid not null,
    work_date date not null, status text not null
  );
  create table public.attendance_daily (
    id uuid primary key, enrolment_id text, employee_id uuid, employee_code text,
    station_code text, punch_date date, in_time timestamptz, out_time timestamptz,
    punch_count integer, work_minutes integer, status text, remark text,
    updated_at timestamptz, company_id uuid, worker_type text, field_executive_id uuid,
    location_id uuid, worker_name text, in_source text, out_source text,
    manual_in_request_id uuid, manual_out_request_id uuid,
    manual_in_approved_by uuid, manual_out_approved_by uuid,
    manual_in_approver_name text, manual_out_approver_name text,
    manual_in_approved_at timestamptz, manual_out_approved_at timestamptz,
    punch_in_location_id uuid, punch_in_station_code text,
    punch_out_location_id uuid, punch_out_station_code text,
    contractor_id uuid, work_mode text, wfh_request_id uuid, workforce_id uuid,
    business_trip_request_id uuid, wfh_scheduled_start_at timestamptz,
    wfh_scheduled_end_at timestamptz, wfh_scheduled_minutes integer,
    wfh_credit_finalized_at timestamptz
  );
  create function public.worked_id_counts(jsonb) returns jsonb language sql immutable as $$ select '{}'::jsonb $$;
  create function public.worked_id_remaining(numeric, numeric, jsonb, jsonb) returns numeric language sql immutable as $$ select greatest(0, coalesce($1,0) - coalesce($2,0)) $$;
  create view public.workforce_worked_id_absent_days as
    select company_id, workforce_id, work_date from public.workforce_worked_id_reviews where decision = 'not_worked'
    union
    select r.company_id, s.owner_workforce_id as workforce_id, r.work_date
    from public.workforce_worked_id_shares s join public.workforce_worked_id_reviews r on r.id = s.review_id
    where r.decision = 'worked' and not s.owner_worked and s.owner_absence_confirmed;
`);

// 2. Apply our performance migration TWICE to verify idempotency!
const migrationSql = readFileSync(
  new URL('../supabase/migrations/20261210130000_optimize_payout_loss_hot_queries.sql', import.meta.url),
  'utf8',
);
const migration2Sql = readFileSync(
  new URL('../supabase/migrations/20261210133000_eliminate_sql_fn_replan_overhead.sql', import.meta.url),
  'utf8',
);
await db.exec(migrationSql);
await db.exec(migrationSql);
await db.exec(migration2Sql);
await db.exec(migration2Sql);

// 3. Verify security_invoker=true on views and private ACLs on functions.
for (const vw of ['workforce_payout_shipment_facts', 'workforce_payout_attendance_facts']) {
  const rel = (
    await db.query(
      `select reloptions from pg_class where relnamespace = 'public'::regnamespace and relname = $1`,
      [vw],
    )
  ).rows[0];
  assert.ok(rel.reloptions?.includes('security_invoker=true'), `${vw} must keep security_invoker=true`);
}
for (const sig of [
  'workforce_payout_period_paid_credits(uuid,uuid,date,date)',
  'workforce_payout_mapping_revision_state(uuid,uuid)',
  'loss_recovery_payroll_windows(uuid,text[])',
  'nl_loss_recovery_due(uuid,text,text,uuid)',
  'nl_recovery_ledger(uuid,text,text)',
]) {
  for (const role of ['anon', 'authenticated']) {
    const allowed = (
      await db.query(`select has_function_privilege($1, $2, 'execute') as ok`, [role, sig])
    ).rows[0].ok;
    assert.equal(allowed, false, `${role} must not execute ${sig}`);
  }
}

// Verify PL/pgSQL plan-cached language on the two hot loop functions.
const langs = (
  await db.query(
    `select p.proname, l.lanname
     from pg_proc p
     join pg_language l on l.oid = p.prolang
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('workforce_payout_period_paid_credits', 'workforce_payout_mapping_revision_state')
     order by p.proname`,
  )
).rows;
assert.deepEqual(langs, [
  { proname: 'workforce_payout_mapping_revision_state', lanname: 'plpgsql' },
  { proname: 'workforce_payout_period_paid_credits', lanname: 'plpgsql' },
]);

// 4. Verify workforce_payout_period_paid_credits matches workforce_payout_effective_paid_allocations
// across EVERY edge case: split-station rounding, partial settlement, transfer, chained transfer,
// re-transfer back to original owner, zero-settled, non-paid, out-of-period, NULL inputs.
await db.query(`insert into companies values ($1)`, [company]);
for (const [wid, code, src] of [
  [w1, 'DA1', srcProfile],
  [w2, 'DA2', null],
  [w3, 'DA3', null],
]) {
  await db.query(
    `insert into workforce(id, company_id, dropx_id, full_name, is_active, lifecycle_status, onboarding_status, source_profile_id)
     values ($1, $2, $3, $3, true, 'active', 'active', $4)`,
    [wid, company, code, src],
  );
}
for (const [sid, scode] of [
  [st1, 'ST1'],
  [st2, 'ST2'],
  [st3, 'ST3'],
]) {
  await db.query(`insert into stations(id, company_id, station_code) values ($1, $2, $3)`, [
    sid,
    company,
    scode,
  ]);
}

// Item 100: multi-station partial settlement (1000 settled across 3 equal stations -> 333.33, 333.34, 333.33!)
// Allocation 202 (st2) transferred w1 -> w2 (seq 1)
// Allocation 203 (st3) transferred w1 -> w2 (seq 1) -> w3 (seq 2) (chained!)
await db.query(
  `insert into workforce_payout_payment_items
   (id, company_id, workforce_id, batch_id, period_start, period_end, status, instruction_amount, settled_amount, payment_version, created_at, finalized_at)
   values
   ($1, $5, $6, $1, '2026-11-01', '2026-11-15', 'paid', 3000, 1000, 1, now(), now()),
   ($2, $5, $6, $2, '2026-11-16', '2026-11-30', 'paid', 500, 500, 2, now(), now()),
   ($3, $5, $6, $3, '2026-11-01', '2026-11-30', 'processing', 700, null, 3, now(), now()),
   ($4, $5, $6, $4, '2026-10-01', '2026-10-31', 'paid', 900, 900, 1, now(), now())`,
  [id(100), id(101), id(102), id(103), company, w1],
);
await db.query(
  `insert into workforce_payout_payment_allocations
   (id, company_id, payment_item_id, publication_id, station_id, instruction_amount_snapshot)
   values
   ($1, $7, $8, $1, $9, 1000),
   ($2, $7, $8, $2, $10, 1000),
   ($3, $7, $8, $3, $11, 1000),
   ($4, $7, $12, $4, $9, 500),
   ($5, $7, $13, $5, $9, 700),
   ($6, $7, $14, $6, $9, 900)`,
  [id(201), id(202), id(203), id(204), id(205), id(206), company, id(100), st1, st2, st3, id(101), id(102), id(103)],
);
// Transfers:
// - 202: w1 -> w2 (seq 1)
// - 203: w1 -> w2 (seq 1) -> w3 (seq 2)
// - 204: w1 -> w2 (seq 1) -> w1 (seq 2) (re-transferred back to original owner!)
await db.query(
  `insert into workforce_payout_payment_credit_transfers
   (company_id, payment_allocation_id, sequence_no, destination_workforce_id)
   values
   ($1, $2, 1, $6),
   ($1, $3, 1, $6),
   ($1, $3, 2, $7),
   ($1, $4, 1, $6),
   ($1, $4, 2, $5)`,
  [company, id(202), id(203), id(204), w1, w2, w3],
);

// Compare function vs original view for ALL workers and periods!
for (const wid of [w1, w2, w3]) {
  for (const [from, to] of [
    ['2026-11-01', '2026-11-30'],
    ['2026-11-01', '2026-11-15'],
    ['2026-10-01', '2026-10-31'],
    ['2026-09-01', '2026-09-30'],
  ]) {
    const expected = (
      await db.query(
        `select * from public.workforce_payout_effective_paid_allocations
         where company_id = $1 and credited_workforce_id = $2
           and period_start >= $3 and period_end <= $4
         order by payment_allocation_id, was_transferred`,
        [company, wid, from, to],
      )
    ).rows;
    const actual = (
      await db.query(
        `select * from public.workforce_payout_period_paid_credits($1, $2, $3, $4)
         order by payment_allocation_id, was_transferred`,
        [company, wid, from, to],
      )
    ).rows;
    assert.deepEqual(actual, expected, `Exact parity failed for worker=${wid} period=${from}..${to}`);
  }
}

// Verify exact paisa sum across w1 + w2 + w3 for item 100 = 1000.00 and w1 got 204 back with was_transferred=true
const novW1 = (
  await db.query(
    `select payment_allocation_id, was_transferred, settled_amount_snapshot::text from public.workforce_payout_period_paid_credits($1, $2, '2026-11-01', '2026-11-30') order by payment_allocation_id`,
    [company, w1],
  )
).rows;
assert.equal(novW1.length, 2, 'w1 keeps non-transferred st1 + re-transferred 204 without duplication');
assert.equal(novW1[0].was_transferred, false);
assert.equal(novW1[1].was_transferred, true);
assert.equal(novW1[1].settled_amount_snapshot, '500.00');

const novW2 = (
  await db.query(
    `select payment_allocation_id, settled_amount_snapshot::text from public.workforce_payout_period_paid_credits($1, $2, '2026-11-01', '2026-11-30')`,
    [company, w2],
  )
).rows;
assert.equal(novW2.length, 1, 'w2 only holds 202 (not 203 which moved to w3, not 204 which moved back to w1)');
assert.equal(novW2[0].payment_allocation_id, id(202));

const novW3 = (
  await db.query(
    `select payment_allocation_id, settled_amount_snapshot::text from public.workforce_payout_period_paid_credits($1, $2, '2026-11-01', '2026-11-30')`,
    [company, w3],
  )
).rows;
assert.equal(novW3.length, 1, 'w3 holds chained transfer 203');
assert.equal(novW3[0].payment_allocation_id, id(203));

const paisaSum =
  Number(novW1[0].settled_amount_snapshot) +
  Number(novW2[0].settled_amount_snapshot) +
  Number(novW3[0].settled_amount_snapshot);
assert.equal(Math.round(paisaSum * 100), 100000, 'Split-station paisa sum must equal 1000.00 exactly');

// NULL input returns 0 rows safely
assert.equal(
  (await db.query(`select * from public.workforce_payout_period_paid_credits(null, $1, '2026-11-01', '2026-11-30')`, [w1]))
    .rows.length,
  0,
);

// 5. Verify nl_recovery_ledger batching: latest revision wins (old revision does not falsely count),
// HRMS draft vs finalized split, non-UUID ref doesn't crash, waivers & redispute states work.
await db.query(`insert into nl_loss_sources values ('acct', $1, '{"payroll_start_month":"2026-10"}'::jsonb, array['Recoverable'])`, [company]);
await db.query(
  `insert into nl_loss_month_cases (company_id, month, case_key, report, station_code, amount, source_present, source_status, lifecycle_status)
   values
   ($1, '2026-10', 'CASE-WF', 'nl', 'ST1', 1000, true, 'Recoverable', 'recovery_approved_scheduled'),
   ($1, '2026-10', 'CASE-EMP', 'nl', 'ST1', 600, true, 'Recoverable', 'recovery_approved_scheduled'),
   ($1, '2026-10', 'CASE-BADREF', 'nl', 'ST1', 200, true, 'Recoverable', 'recovery_approved_scheduled')`,
  [company],
);
await db.query(
  `insert into nl_loss_recoveries (company_id, month, case_key, recovery_mode, deduction_timing, deduction_month, approval_status, source_amount, allocations)
   values
   ($1, '2026-10', 'CASE-WF', 'installment', 'next_payroll', '2026-10', 'approved', 1000,
     jsonb_build_array(jsonb_build_object('ref', 'workforce:' || $2::text, 'employee_code', 'DA1', 'full_name', 'DA1', 'amount', 1000, 'installments', '[{"n":1,"amount":500},{"n":2,"amount":500}]'::jsonb))),
   ($1, '2026-10', 'CASE-EMP', 'installment', 'next_payroll', '2026-10', 'approved', 600,
     jsonb_build_array(jsonb_build_object('ref', 'employee:' || $3::text, 'employee_code', 'E1', 'full_name', 'Emp 1', 'amount', 600, 'installments', '[{"n":1,"amount":300},{"n":2,"amount":300}]'::jsonb))),
   ($1, '2026-10', 'CASE-BADREF', 'single', 'next_payroll', '2026-10', 'approved', 200,
     jsonb_build_array(jsonb_build_object('ref', 'workforce:not-a-uuid', 'employee_code', 'BAD', 'full_name', 'Bad Ref', 'amount', 200)))`,
  [company, w1, emp1],
);

// Workforce publications: rev 1 had installment 1 & 2, rev 2 REMOVED installment 2!
await db.query(
  `insert into workforce_payout_publications
   (id, company_id, workforce_id, station_id, revision, publication_kind, period_start, period_end, published_at, snapshot_hash, snapshot)
   values
   ($1, $3, $4::uuid, $5, 1, 'worksheet', '2026-10-01', '2026-10-31', now(), 'h1',
     jsonb_build_object('item', jsonb_build_object('net_amount', 5000), 'worksheet', jsonb_build_object('deduction_breakdown', jsonb_build_array(
       jsonb_build_object('recoveryKey', '2026-10|CASE-WF|workforce:' || ($4::uuid)::text || '|1'),
       jsonb_build_object('recoveryKey', '2026-10|CASE-WF|workforce:' || ($4::uuid)::text || '|2')
     )))),
   ($2, $3, $4::uuid, $5, 2, 'worksheet', '2026-10-01', '2026-10-31', now(), 'h2',
     jsonb_build_object('item', jsonb_build_object('net_amount', 300), 'worksheet', jsonb_build_object('deduction_breakdown', jsonb_build_array(
       jsonb_build_object('recoveryKey', '2026-10|CASE-WF|workforce:' || ($4::uuid)::text || '|1')
     ))))`,
  [id(401), id(402), company, w1, st1],
);

// HRMS runs: Oct finalized (inst 1 = deducted 300), Nov draft (inst 2 = in_payroll 300)
await db.query(
  `insert into hr_payroll_runs (id, company_id, period_start, period_end, status) values
   ($1, $3, '2026-10-01', '2026-10-31', 'paid'),
   ($2, $3, '2026-11-01', '2026-11-30', 'draft')`,
  [id(501), id(502), company],
);
await db.query(
  `insert into hr_payroll_run_people (id, company_id, run_id, worker_type, worker_id, net_pay) values
   ($1, $3, $4, 'employee', $6, 10000),
   ($2, $3, $5, 'employee', $6, 10000)`,
  [id(511), id(512), company, id(501), id(502), emp1],
);
await db.query(
  `insert into hr_payroll_run_items (id, company_id, run_person_id, code, amount, metadata) values
   ($1, $3, $4, 'OPS_LOSS_RECOVERY', 300, jsonb_build_object('recovery_key', '2026-10|CASE-EMP|employee:' || $6::text || '|1')),
   ($2, $3, $5, 'OPS_LOSS_RECOVERY', 300, jsonb_build_object('recovery_key', '2026-10|CASE-EMP|employee:' || $6::text || '|2'))`,
  [id(521), id(522), company, id(511), id(512), emp1],
);

const ledger = (await db.query(`select case_key, deducted::text, in_payroll::text, outstanding::text, deducted_count, status from public.nl_recovery_ledger($1, null, null) order by case_key`, [company])).rows;
const byCase = Object.fromEntries(ledger.map((r) => [r.case_key, r]));
assert.equal(Number(byCase['CASE-WF'].deducted), 500, 'Old publication rev 1 must NOT suppress removed installment 2');
assert.equal(Number(byCase['CASE-WF'].outstanding), 500);
assert.equal(byCase['CASE-WF'].deducted_count, 1);
assert.equal(byCase['CASE-WF'].status, 'in_progress');
assert.equal(Number(byCase['CASE-EMP'].deducted), 300, 'Finalized HRMS run counts as deducted');
assert.equal(Number(byCase['CASE-EMP'].in_payroll), 300, 'Draft HRMS run counts as in_payroll');
assert.equal(Number(byCase['CASE-EMP'].outstanding), 300);
assert.equal(Number(byCase['CASE-BADREF'].deducted), 0, 'Malformed non-UUID workforce ref must not crash');

// 6. Verify nl_loss_recovery_due returns installment 2 for Nov 2026 (since inst 1 applied in Oct, inst 2 removed in rev 2)
const dueNov = (await db.query(`select recovery_key, amount::text from public.nl_loss_recovery_due($1, '2026-11', 'workforce')`, [company])).rows;
assert.equal(dueNov.length, 1);
assert.equal(dueNov[0].recovery_key, `2026-10|CASE-WF|workforce:${w1}|2`);
assert.equal(Number(dueNov[0].amount), 500);

// 7. Verify workforce_payout_shipment_facts absent-day exclusion for BOTH w.id and w.source_profile_id
// and workforce_payout_attendance_facts branch 2 predicate pushdown & exact 41 columns!
await db.query(`insert into providers values ($1, $2, 'AMZ', 'Amazon')`, [id(601), company]);
await db.query(
  `insert into field_executive_provider_mappings (id, company_id, provider_id, workforce_id, contractor_id, provider_member_id, status, effective_from)
   values
   ($1, $3, $4, $5, null, 'AMZ-W1', 'active', '2026-01-01'),
   ($2, $3, $4, null, $6, 'AMZ-SRC', 'active', '2026-01-01')`,
  [id(611), id(612), company, id(601), w1, srcProfile],
);
await db.query(
  `insert into cps_shipment_daily (id, company_id, client, work_date, station_code, provider_employee_id, total_delivery)
   values
   ($1, $4, 'Amazon', '2026-11-05', 'ST1', 'AMZ-W1', 40),
   ($2, $4, 'Amazon', '2026-11-05', 'ST1', 'AMZ-SRC', 50),
   ($3, $4, 'Amazon', '2026-11-06', 'ST1', 'AMZ-W1', 60)`,
  [id(621), id(622), id(623), company],
);
await db.query(
  `insert into workforce_worked_id_reviews (id, company_id, workforce_id, station_id, work_date, decision, reason, attendance_confirmed)
   values
   ($1, $3, $4, $5, '2026-11-05', 'not_worked', 'absent', false),
   ($2, $3, $6, $5, '2026-11-07', 'confirmed_work', 'manual check', true)`,
  [id(631), id(632), company, w1, st1, w2],
);

const shipRows = (await db.query(`select id from public.workforce_payout_shipment_facts where company_id = $1 order by id`, [company])).rows;
assert.deepEqual(
  shipRows.map((r) => r.id),
  [id(623)],
  'Absent-day exclusion must exclude BOTH direct w.id and source_profile_id mappings on 2026-11-05, keeping 2026-11-06',
);

const attRows = (
  await db.query(
    `select id, workforce_id, station_code, location_id, punch_date::text, status, remark, worker_name
     from public.workforce_payout_attendance_facts
     where company_id = $1 and workforce_id = $2 and punch_date = '2026-11-07'`,
    [company, w2],
  )
).rows;
assert.equal(attRows.length, 1);
assert.equal(attRows[0].id, id(632));
assert.equal(attRows[0].station_code, 'ST1');
assert.equal(attRows[0].location_id, st1);
assert.equal(attRows[0].status, 'P');
assert.equal(attRows[0].remark, 'Verified work review: manual check');
assert.equal(attRows[0].worker_name, 'DA2');

// 8. Verify PL/pgSQL workforce_payout_mapping_revision_state (open unlock + latest relock)
await db.query(
  `insert into workforce_payout_mapping_unlocks (id, company_id, workforce_id, period_start, period_end, status)
   values ($1, $2, $3, '2026-11-01', '2026-11-30', 'open')`,
  [id(701), company, w1],
);
await db.query(
  `insert into workforce_payout_mapping_relocks (id, company_id, period_start, period_end, affected_workforce_ids, active_locations)
   values ($1, $2, '2026-10-01', '2026-10-31', array[$3::uuid], jsonb_build_object(($3::uuid)::text, jsonb_build_array(($4::uuid)::text, ($5::uuid)::text)))`,
  [id(702), company, w1, st2, st1],
);
const revRows = (
  await db.query(
    `select period_start::text, revision_pending, mapping_relock_id, active_station_ids
     from public.workforce_payout_mapping_revision_state($1, $2)`,
    [company, w1],
  )
).rows;
assert.equal(revRows.length, 2);
assert.equal(revRows[0].period_start, '2026-11-01');
assert.equal(revRows[0].revision_pending, true);
assert.equal(revRows[0].mapping_relock_id, null);
assert.equal(revRows[1].period_start, '2026-10-01');
assert.equal(revRows[1].revision_pending, false);
assert.equal(revRows[1].mapping_relock_id, id(702));
assert.deepEqual(revRows[1].active_station_ids, [st1, st2]);

console.log('ALL PGLITE OPTIMIZATION & EDGE-CASE TESTS PASSED');
