// requested_out_time may be null for IN-only corrections. Apply twice. Run from repo root.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";

const db = new PGlite();
await db.exec(`
  create table public.attendance_regularization_requests (
    id uuid primary key default gen_random_uuid(),
    requested_in_time time not null,
    requested_out_time time not null
  );
`);

const sql = readFileSync(
  "supabase/migrations/20261216120000_attendance_regularization_nullable_out.sql",
  "utf8"
);
await db.exec(sql);
await db.exec(sql);

let fails = 0;
const ok = (name, condition) => {
  if (!condition) fails += 1;
  console.log(condition ? "PASS" : "FAIL", name);
};

const nullable = (await db.query(`
  select is_nullable
  from information_schema.columns
  where table_schema = 'public'
    and table_name = 'attendance_regularization_requests'
    and column_name = 'requested_out_time'
`)).rows[0]?.is_nullable;
ok("requested_out_time is nullable", nullable === "YES");

await db.query(`
  insert into public.attendance_regularization_requests (requested_in_time, requested_out_time)
  values ('09:30'::time, null)
`);
ok("IN-only row inserts with null OUT", (await db.query(
  "select count(*)::int n from public.attendance_regularization_requests where requested_out_time is null"
)).rows[0].n === 1);

try {
  await db.query(`
    insert into public.attendance_regularization_requests (requested_in_time, requested_out_time)
    values (null, '18:00'::time)
  `);
  fails += 1;
  console.log("FAIL requested_in_time still required");
} catch {
  console.log("PASS requested_in_time still required");
}

if (fails) {
  console.error(`${fails} check(s) failed`);
  process.exit(1);
}
console.log("All attendance regularization nullable-out migration checks passed");
