import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const db=new PGlite();
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const company=id(1),actor=id(2),station=id(3),worker=id(4),expired=id(5),future=id(6),operation=id(7);
await db.exec(`create role anon;create role authenticated;create role service_role;
create table companies(id uuid primary key);create table profiles(id uuid primary key,company_id uuid,is_active boolean);
create table workforce_payout_publications(id uuid primary key,company_id uuid,workforce_id uuid,station_id uuid,period_start date,period_end date,revision int,publication_kind text,review_until timestamptz,snapshot jsonb,notification_status text,notification_error text,notification_reference text,notification_attempted_at timestamptz,notify_at timestamptz);
create function lock_workforce_payment_allocation_company(uuid) returns void language sql as 'select';
insert into companies values('${company}');insert into profiles values('${actor}','${company}',true);
insert into workforce_payout_publications(id,company_id,workforce_id,station_id,period_start,period_end,revision,publication_kind,review_until,snapshot)
values('${expired}','${company}','${worker}','${station}','2026-11-01','2026-11-30',1,'worksheet',now()-interval '2 days','{"net":100}'),
('${future}','${company}','${id(8)}','${station}','2026-11-01','2026-11-30',1,'worksheet',now()+interval '2 days','{"net":200}');`);
const sql=readFileSync(new URL('../supabase/migrations/20261207113507_extend_workforce_dispute_window.sql',import.meta.url),'utf8');
await db.exec(sql);
await db.exec('create trigger immutable before update on workforce_payout_publications for each row execute function guard_workforce_payout_publication_immutable();');
await db.exec(sql);
const before=(await db.query('select id,review_until,snapshot from workforce_payout_publications order by id')).rows;
const save=(ids=[expired,future],op=operation,hours=24,locations=[station],tenant=company)=>db.query(`select workforce_extend_payout_dispute_window($1,$2,$3,$4::uuid[],$5,'Requested extension',$6::uuid[]) result`,[tenant,actor,op,ids,hours,locations]);
const first=(await save()).rows[0].result;assert.equal(first.extended,2);
const after=(await db.query('select id,review_until,snapshot from workforce_payout_publications order by id')).rows;
assert.ok(after[0].review_until.getTime()>Date.now()+23*3600000);
assert.equal(after[1].review_until.getTime()-before[1].review_until.getTime(),24*3600000);
assert.deepEqual(after.map(p=>p.snapshot),before.map(p=>p.snapshot));
assert.equal((await save()).rows[0].result.replayed,true);
await assert.rejects(save([expired,future],operation,24,[]),/location scope/);
assert.equal((await db.query('select count(*)::int n from workforce_payout_dispute_window_extensions')).rows[0].n,2);
await assert.rejects(save([expired,future],operation,48),/different values/);
await assert.rejects(save([expired],id(9),0),/1–720/);
await assert.rejects(save([expired],id(9),721),/1–720/);
await assert.rejects(save([expired],id(9),24,[]),/location scope/);
await assert.rejects(save([expired],id(9),24,null,id(10)),/active company user/);
await assert.rejects(save([expired,id(11)],id(9)),/location scope/);
await assert.rejects(db.query("update workforce_payout_publications set review_until=review_until+interval '1 hour' where id=$1",[expired]),/immutable/);
await assert.rejects(db.query("update workforce_payout_publications set snapshot='{}' where id=$1",[expired]),/immutable/);
await db.query(`insert into workforce_payout_publications select $1,company_id,workforce_id,station_id,period_start,period_end,2,publication_kind,review_until,snapshot,notification_status,notification_error,notification_reference,notification_attempted_at,notify_at from workforce_payout_publications where id=$2`,[id(12),expired]);
await assert.rejects(save([expired],id(9)),/newer publication/);
for(const role of ['anon','authenticated']) {
 const grants=(await db.query(`select has_table_privilege($1,'workforce_payout_dispute_window_extensions','insert') writable,has_function_privilege($1,'workforce_extend_payout_dispute_window(uuid,uuid,uuid,uuid[],integer,text,uuid[])','execute') callable`,[role])).rows[0];
 assert.equal(grants.writable,false);assert.equal(grants.callable,false);
}
await db.close();console.log('Dispute extension: repeat-safe migration, expired/future deadlines, audit, idempotency, bounds, scope, latest revision and snapshot immutability passed.');
