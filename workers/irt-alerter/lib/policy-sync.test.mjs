import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { IRT_MESSAGE_TYPES, irtFallbackPolicy } from "./policy.mjs";
import { decideDsMessageSend } from "./ds-message-policy-rest.mjs";

const original = fileURLToPath(new URL("../../ds-message-policy-rest.mjs", import.meta.url));
const vendored = fileURLToPath(new URL("./ds-message-policy-rest.mjs", import.meta.url));

test("vendored policy module matches workers/ds-message-policy-rest.mjs", { skip: !existsSync(original) && "original not present (deployed copy)" }, () => {
  const strip = (s) => s.replace(/^\/\/ Vendored copy[^\n]*\n\/\/ Keep in sync[^\n]*\n/, "").replace(/\r\n/g, "\n").trim();
  assert.equal(strip(readFileSync(vendored, "utf8")), strip(readFileSync(original, "utf8")), "re-copy workers/ds-message-policy-rest.mjs into lib/ (keep the 2 header lines)");
});

test("fallback policies allow an immediate send for all four IRT message types", () => {
  assert.equal(IRT_MESSAGE_TYPES.length, 4);
  for (const t of IRT_MESSAGE_TYPES) {
    const d = decideDsMessageSend({ policy: irtFallbackPolicy(t), lastSentAtMs: Date.now(), nowMs: Date.now() });
    assert.equal(d.allowSend, true, t);
  }
});
