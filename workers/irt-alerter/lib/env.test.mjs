import test from "node:test";
import assert from "node:assert/strict";
import { GROUP_JID_RE, envNum, parseEnv } from "./env.mjs";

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
