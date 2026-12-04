import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GROUP_JID_RE, envNum, loadEnv, parseEnv } from "./env.mjs";

test("loadEnv: real env > .env.local > .env, and a blank .env.local value never hides a real one", () => {
  const dir = mkdtempSync(join(tmpdir(), "irt-env-"));
  try {
    writeFileSync(join(dir, ".env"), "PORTAL_URL=\nIRT_WORKER_SECRET=\nFROM_ENV=base\nREAL=base\nBLANK_LOCAL=base\nSTOW_POLL_MINUTE=50\n");
    writeFileSync(join(dir, ".env.local"), "PORTAL_URL=https://portal.example\nIRT_WORKER_SECRET=s3cret\nREAL=local\nBLANK_LOCAL=\n");
    const env = { REAL: "process" };
    loadEnv({ root: dir, env });
    assert.equal(env.PORTAL_URL, "https://portal.example"); // a blank .env value did not shadow .env.local
    assert.equal(env.IRT_WORKER_SECRET, "s3cret");
    assert.equal(env.REAL, "process"); // real env wins
    assert.equal(env.BLANK_LOCAL, "base"); // blank local ignored
    assert.equal(env.FROM_ENV, "base");
    assert.equal(env.STOW_POLL_MINUTE, "50");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadEnv: works with neither file or only .env", () => {
  const dir = mkdtempSync(join(tmpdir(), "irt-env-"));
  try {
    const env = {};
    loadEnv({ root: dir, env });
    assert.deepEqual(env, {});
    writeFileSync(join(dir, ".env"), "A=1\r\n");
    loadEnv({ root: dir, env });
    assert.equal(env.A, "1");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parseEnv handles BOM, CRLF, quotes, comments and spaces", () => {
  const e = parseEnv('\uFEFF# c\r\nA=1\r\nB="two words"\r\n  C = 3  \r\nD=\r\n');
  assert.equal(e.A, "1");
  assert.equal(e.B, "two words");
  assert.equal(e.C, "3");
  assert.equal(e.D, "");
});

test("envNum falls back on blank, junk and out-of-range values", () => {
  process.env.T_BLANK = "";
  process.env.T_JUNK = "abc";
  process.env.T_LOW = "1";
  process.env.T_OK = "45";
  assert.equal(envNum("T_MISSING", 30), 30);
  assert.equal(envNum("T_BLANK", 30), 30);
  assert.equal(envNum("T_JUNK", 30), 30);
  assert.equal(envNum("T_LOW", 30, { min: 5 }), 30);
  assert.equal(envNum("T_OK", 30, { min: 5 }), 45);
});

test("group jid pattern", () => {
  assert.ok(GROUP_JID_RE.test("120363429732355530@g.us"));
  assert.ok(!GROUP_JID_RE.test("919876543210@s.whatsapp.net"));
  assert.ok(!GROUP_JID_RE.test(""));
});
