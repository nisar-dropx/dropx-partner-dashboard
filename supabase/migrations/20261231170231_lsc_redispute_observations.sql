-- The reader cannot settle cases. Keep observations separate from the audited NL windows.
create table if not exists public.nl_lsc_runs (
 company_id uuid not null, slot text not null, started_at timestamptz not null default now(),
 finished_at timestamptz, state text not null, session_created_at timestamptz,
 coverage jsonb not null default '{}', primary key(company_id,slot)
);
create table if not exists public.nl_lsc_observations (
 company_id uuid not null, slot text not null, ticket text not null check(ticket ~ '^[0-9]{8}$'),
 station text not null check(station ~ '^[A-Z0-9]{3,10}$'), observed_at timestamptz not null default now(),
 findings jsonb not null, primary key(company_id,slot,ticket),
 foreign key(company_id,slot) references public.nl_lsc_runs(company_id,slot) on delete cascade
);
create table if not exists public.nl_lsc_clarifications (
 company_id uuid not null, month text not null, case_key text not null,
 decision_version int not null, original_note text not null, outcome_on date not null,
 explanation text not null check(length(explanation) between 10 and 700),
 created_at timestamptz not null default now(), primary key(company_id,month,case_key,decision_version)
);
alter table public.nl_lsc_runs enable row level security;
alter table public.nl_lsc_observations enable row level security;
alter table public.nl_lsc_clarifications enable row level security;
revoke all on public.nl_lsc_runs,public.nl_lsc_observations,public.nl_lsc_clarifications from public,anon,authenticated;
grant select,insert,update on public.nl_lsc_runs to service_role;
grant select,insert on public.nl_lsc_observations,public.nl_lsc_clarifications to service_role;
