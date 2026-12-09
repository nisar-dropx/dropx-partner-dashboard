import assert from "node:assert/strict";
import test from "node:test";
import {
  checkPanAadhaarViaItPortal,
  isIdspayPanAadhaarConclusive,
  parseItPortalGetEntityResponse
} from "./pan-aadhaar-it-portal.ts";

test("isIdspayPanAadhaarConclusive accepts LINK-001/LINK-002 and rejects provider auth errors", () => {
  assert.equal(isIdspayPanAadhaarConclusive({ data: { code: "LINK-001" } }), true);
  assert.equal(isIdspayPanAadhaarConclusive({ data: { code: "LINK-002" } }), true);
  assert.equal(isIdspayPanAadhaarConclusive({ result_code: 101 }), true);
  assert.equal(isIdspayPanAadhaarConclusive({ status: { code: 401 }, message: "Not authorized" }), false);
  assert.equal(isIdspayPanAadhaarConclusive({ status: { code: 403 }, message: "Forbidden" }), false);
  assert.equal(isIdspayPanAadhaarConclusive({ message: "Service unavailable" }), false);
});

test("parseItPortalGetEntityResponse handles linked, unlinked, other-aadhaar, and invalid inputs", () => {
  assert.deepEqual(
    parseItPortalGetEntityResponse({
      messages: [{ code: "EF40124", desc: "Your PAN ECXXXXXX2C is already linked to given Aadhaar 63XXXXXXXX21" }]
    }),
    {
      linked: true,
      message: "Your PAN ECXXXXXX2C is already linked to given Aadhaar 63XXXXXXXX21",
      msgCode: "EF40124"
    }
  );

  assert.deepEqual(
    parseItPortalGetEntityResponse({
      messages: [{ code: "EF40082", desc: "PAN not linked with Aadhaar." }]
    }),
    {
      linked: false,
      message: "PAN not linked with Aadhaar.",
      msgCode: "EF40082"
    }
  );

  const otherAadhaar = parseItPortalGetEntityResponse({
    messages: [{ code: "EF40125", desc: "Your PAN is linked with some other Aadhaar." }]
  });
  assert.equal(otherAadhaar?.linked, false);

  const invalid = parseItPortalGetEntityResponse({
    messages: [{ code: "EF40077", desc: "Please enter a valid 12 digit Aadhaar number." }]
  });
  assert.equal(invalid?.linked, false);
  assert.equal(invalid?.invalidInput, true);
});

test("checkPanAadhaarViaItPortal falls back to Workforce-worker when direct IT portal fetch fails", async () => {
  const prevKey = process.env.WORKFORCE_AMAZON_WORKER_KEY;
  const prevUrl = process.env.WORKFORCE_AMAZON_WORKER_URL;
  process.env.WORKFORCE_AMAZON_WORKER_KEY = "test-worker-key";
  process.env.WORKFORCE_AMAZON_WORKER_URL = "https://worker.example";
  const calls = [];

  try {
    const result = await checkPanAadhaarViaItPortal("ECKPM7092C", "631974599921", {
      fetchImpl: async (input) => {
        const url = String(input);
        calls.push(url);
        if (url.includes("incometax.gov.in")) {
          throw new Error("connection reset");
        }
        return new Response(
          JSON.stringify({
            linked: true,
            message: "Your PAN ECXXXXXX2C is already linked to given Aadhaar 63XXXXXXXX21",
            msgCode: "EF40124"
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
    });

    assert.equal(calls.length, 2);
    assert.match(calls[0], /eportal\.incometax\.gov\.in\/iec\/servicesapi\/getEntity/);
    assert.equal(calls[1], "https://worker.example/api/admin/it-portal/pan-aadhaar");
    assert.deepEqual(result, {
      linked: true,
      message: "Your PAN ECXXXXXX2C is already linked to given Aadhaar 63XXXXXXXX21",
      msgCode: "EF40124"
    });
  } finally {
    if (prevKey === undefined) delete process.env.WORKFORCE_AMAZON_WORKER_KEY;
    else process.env.WORKFORCE_AMAZON_WORKER_KEY = prevKey;
    if (prevUrl === undefined) delete process.env.WORKFORCE_AMAZON_WORKER_URL;
    else process.env.WORKFORCE_AMAZON_WORKER_URL = prevUrl;
  }
});
