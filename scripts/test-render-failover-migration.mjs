// Render failover state tables: safe to apply twice, single state row, constrained values, locked down. Run from the repo root.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";

const db = new PGlite();
await db.exec("create role service_role; create role anon; create role authenticated;");
const sql = readFileSync("supabase/migrations/20261202120000_render_failover.sql", "utf8");
const pinSql = readFileSync("supabase/migrations/20261226093000_render_failover_pin.sql", "utf8");
await db.exec(sql);
await db.exec(sql);
await db.exec(pinSql);
await db.exec(pinSql);

let fails = 0;
const ok = (name, condition) => { if (!condition) fails++; console.log(condition ? "PASS" : "FAIL", name); };
const throws = async (name, query, pattern) => {
  try { await db.query(query); fails++; console.log("FAIL", name, "did not raise"); }
  catch (error) { const good = pattern.test(error.message); if (!good) fails++; console.log(good ? "PASS" : "FAIL", name, good ? "" : error.message); }
};

const state = (await db.query("select * from render_failover_state")).rows;
ok("Exactly one state row after applying twice", state.length === 1 && state[0].id === 1);
ok("Starts as external, idle and unlocked", state[0].active_provider === "external" && state[0].phase === "idle" && state[0].lock_owner === null);
await throws("A second state row is refused", "insert into render_failover_state (id) values (2)", /check constraint/);
await throws("Unknown provider refused", "update render_failover_state set active_provider = 'C'", /check constraint/);
await throws("Unknown phase refused", "update render_failover_state set phase = 'half'", /check constraint/);
await throws("Unknown mode override refused", "update render_failover_state set mode_override = 'maybe'", /check constraint/);
await throws("Unknown pin provider refused", "update render_failover_state set pin_provider = 'C'", /check constraint/);
await db.exec("update render_failover_state set pin_provider = 'B', pin_until = '2027-01-05T18:30:00Z'");
ok("Pin columns accept B and a timestamp", (await db.query("select pin_provider from render_failover_state")).rows[0].pin_provider === "B");
await db.exec("update render_failover_state set active_provider = 'B', mode_override = 'live', phase = 'verifying', switched_utc_month = '2026-12'");
ok("Valid values accepted", (await db.query("select active_provider from render_failover_state")).rows[0].active_provider === "B");

// The atomic lock the cron uses: only one of two competing updates wins.
await db.exec("update render_failover_state set lock_owner = null, lock_until = null");
const lock = (owner) => db.query(`update render_failover_state set lock_owner = '${owner}', lock_until = now() + interval '5 minutes'
  where id = 1 and (lock_until is null or lock_until < now()) returning id`);
ok("First run takes the lock", (await lock("run-1")).rows.length === 1);
ok("Second run cannot while it is held", (await lock("run-2")).rows.length === 0);
await db.exec("update render_failover_state set lock_until = now() - interval '1 minute'");
ok("An expired lock can be taken over", (await lock("run-2")).rows.length === 1);

await db.exec("insert into render_failover_events (kind, level, detail) values ('check_ok', 'info', '{\"a\":1}')");
await throws("Unknown event level refused", "insert into render_failover_events (kind, level) values ('x', 'fatal')", /check constraint/);
ok("Event stored with timestamp", (await db.query("select count(*)::int n from render_failover_events where at is not null")).rows[0].n === 1);

const rls = (await db.query("select relname, relrowsecurity from pg_class where relname in ('render_failover_state','render_failover_events') order by relname")).rows;
ok("Row level security enabled on both tables", rls.length === 2 && rls.every((row) => row.relrowsecurity));
ok("Browser roles have no table access", (await db.query(`select count(*)::int n from information_schema.role_table_grants
  where table_name in ('render_failover_state','render_failover_events') and grantee in ('anon','authenticated','PUBLIC')`)).rows[0].n === 0);
ok("Service role keeps access", (await db.query(`select count(distinct table_name)::int n from information_schema.role_table_grants
  where table_name in ('render_failover_state','render_failover_events') and grantee = 'service_role'`)).rows[0].n === 2);

if (fails) { console.error(`${fails} check(s) failed`); process.exit(1); }
console.log("All render failover migration checks passed");
