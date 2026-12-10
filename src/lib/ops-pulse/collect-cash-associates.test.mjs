import assert from "node:assert/strict";
import test from "node:test";
import {
  manualOtherAssociateOption,
  mapMissingFromDerToOptions,
  mergeCollectCashAssociates,
  selectAssociatesForAddAll
} from "./collect-cash-associates.ts";

test("mergeCollectCashAssociates merges DB + cash-recon + unmapped drivers and excludes __other__", () => {
  const merged = mergeCollectCashAssociates({
    enriched: [
      {
        name: "Arjun PP",
        providerEmployeeId: "200001",
        tasId: "TAS001",
        shipmentType: "Shipment data",
        pendingAmount: 0,
        expectedAmount: 0,
        pendingRecon: 0,
        breakdown: [],
        fromStationDb: true
      }
    ],
    apiMissingFromDer: [
      {
        providerEmployeeId: "2000069858890",
        employeeId: "2000069858890",
        tasId: "AAH9Q3011YF13",
        name: "MUHAMMED SINAN P",
        displayName: "MUHAMMED SINAN P",
        expected: 4500,
        pendingRecon: 0,
        breakdown: [],
        source: "extra",
        shipmentType: "Cash recon worker"
      },
      {
        providerEmployeeId: "AAH9UNMAPPED99",
        employeeId: null,
        tasId: "AAH9UNMAPPED99",
        name: "Unmapped driver AAH9UNMAPPED99",
        displayName: "Unmapped driver AAH9UNMAPPED99",
        expected: 1200,
        pendingRecon: 0,
        breakdown: [],
        source: "extra",
        shipmentType: "Cash recon worker (unmapped)"
      },
      {
        providerEmployeeId: "__other__",
        employeeId: null,
        tasId: null,
        name: "Other",
        displayName: "Other",
        expected: 0,
        pendingRecon: 0,
        breakdown: [],
        source: "other",
        shipmentType: "Manual entry"
      }
    ],
    drivers: [
      {
        employeeId: "2000069858890",
        tasId: "AAH9Q3011YF13",
        driverName: "MUHAMMED SINAN P"
      }
    ],
    savedProviderIds: []
  });

  assert.equal(merged.length, 3);
  assert.equal(merged.some((r) => r.providerEmployeeId === "__other__"), false);
  // Ordered: unsaved expected > 0 descending first, then unsaved Rs 0.
  assert.deepEqual(
    merged.map((r) => r.name),
    ["MUHAMMED SINAN P", "Unmapped · AAH9UNMAPPED99", "Arjun PP"]
  );
  assert.equal(merged[0].requiresManualName, false);
  assert.equal(merged[1].requiresManualName, true);
});

test("mergeCollectCashAssociates deduplicates across employeeId, tasId, and names, preferring DB entry", () => {
  const merged = mergeCollectCashAssociates({
    enriched: [
      {
        name: "MUHAMMED SINAN P",
        providerEmployeeId: "2000069858890",
        tasId: "AAH9Q3011YF13",
        shipmentType: "Shipment data",
        pendingAmount: 2000,
        expectedAmount: 2000,
        pendingRecon: 0,
        breakdown: [],
        fromStationDb: true
      }
    ],
    apiMissingFromDer: [
      // Duplicate by tasId
      {
        providerEmployeeId: "AAH9Q3011YF13",
        employeeId: null,
        tasId: "AAH9Q3011YF13",
        name: "MUHAMMED SINAN P",
        displayName: "MUHAMMED SINAN P",
        expected: 2000,
        pendingRecon: 0,
        breakdown: [],
        source: "extra",
        shipmentType: "Cash recon worker"
      },
      // Duplicate pair within apiMissingFromDer
      {
        providerEmployeeId: "200009",
        employeeId: "200009",
        tasId: "TAS009",
        name: "Rila Muhammed K",
        displayName: "Rila Muhammed K",
        expected: 500,
        pendingRecon: 0,
        breakdown: [],
        source: "extra",
        shipmentType: "Cash recon worker"
      },
      {
        providerEmployeeId: "TAS009",
        employeeId: null,
        tasId: "TAS009",
        name: "Rila Muhammed K",
        displayName: "Rila Muhammed K",
        expected: 500,
        pendingRecon: 0,
        breakdown: [],
        source: "extra",
        shipmentType: "Cash recon worker"
      }
    ],
    drivers: [
      { employeeId: "2000069858890", tasId: "AAH9Q3011YF13", driverName: "MUHAMMED SINAN P" },
      { employeeId: "200009", tasId: "TAS009", driverName: "Rila Muhammed K" }
    ],
    savedProviderIds: []
  });

  assert.equal(merged.length, 2);
  assert.equal(merged[0].providerEmployeeId, "2000069858890");
  assert.equal(merged[0].fromStationDb, true);
  assert.equal(merged[1].providerEmployeeId, "200009");
});

test("mergeCollectCashAssociates works when DB roster is empty and moves saved associates to the end", () => {
  const merged = mergeCollectCashAssociates({
    enriched: [],
    apiMissingFromDer: [
      {
        providerEmployeeId: "200001",
        employeeId: "200001",
        tasId: "TAS001",
        name: "Saved Driver",
        displayName: "Saved Driver",
        expected: 9000,
        pendingRecon: 0,
        breakdown: [],
        source: "extra",
        shipmentType: "Cash recon worker"
      },
      {
        providerEmployeeId: "200002",
        employeeId: "200002",
        tasId: "TAS002",
        name: "Pending Driver",
        displayName: "Pending Driver",
        expected: 1500,
        pendingRecon: 0,
        breakdown: [],
        source: "extra",
        shipmentType: "Cash recon worker"
      }
    ],
    drivers: [
      { employeeId: "200001", tasId: "TAS001", driverName: "Saved Driver" }
    ],
    // Saved under tasId — still recognized as saved via drivers mapping.
    savedProviderIds: ["TAS001"]
  });

  assert.deepEqual(
    merged.map((r) => r.name),
    ["Pending Driver", "Saved Driver"]
  );
});

test("mapMissingFromDerToOptions keeps workforce-resolved names without requiring manual name", () => {
  const options = mapMissingFromDerToOptions([
    {
      providerEmployeeId: "AAH9WORKFORCE1",
      employeeId: null,
      tasId: "AAH9WORKFORCE1",
      name: "Haneefa M",
      displayName: "Haneefa M",
      expected: 800,
      pendingRecon: 0,
      breakdown: [],
      source: "extra",
      shipmentType: "Cash recon worker (workforce)",
      mappedFromWorkforce: true
    }
  ]);

  assert.equal(options.length, 1);
  assert.equal(options[0].name, "Haneefa M");
  assert.equal(options[0].requiresManualName, false);
  assert.equal(options[0].mappedFromWorkforce, true);
});

test("selectAssociatesForAddAll prefers unsaved expected > 0, falls back to DB, and ignores manual-only", () => {
  const manualOnly = [manualOtherAssociateOption()];
  assert.deepEqual(selectAssociatesForAddAll(manualOnly, []), []);

  const mixed = [
    {
      name: "Needs Cash",
      providerEmployeeId: "101",
      tasId: "T101",
      shipmentType: "Cash recon worker",
      pendingAmount: 500,
      expectedAmount: 500,
      pendingRecon: 0,
      breakdown: [],
      fromStationDb: false
    },
    {
      name: "Saved Needs Cash",
      providerEmployeeId: "102",
      tasId: "T102",
      shipmentType: "Shipment data",
      pendingAmount: 700,
      expectedAmount: 700,
      pendingRecon: 0,
      breakdown: [],
      fromStationDb: true
    },
    {
      name: "Zero Expected DB",
      providerEmployeeId: "103",
      tasId: "T103",
      shipmentType: "Shipment data",
      pendingAmount: 0,
      expectedAmount: 0,
      pendingRecon: 0,
      breakdown: [],
      fromStationDb: true
    },
    {
      name: "Zero Expected Extra",
      providerEmployeeId: "104",
      tasId: "T104",
      shipmentType: "Cash recon worker",
      pendingAmount: 0,
      expectedAmount: 0,
      pendingRecon: 0,
      breakdown: [],
      fromStationDb: false
    }
  ];

  // With expected > 0 unsaved, only returns unsaved expected > 0.
  assert.deepEqual(
    selectAssociatesForAddAll(mixed, ["T102"]).map((r) => r.providerEmployeeId),
    ["101"]
  );

  // When all expected > 0 are saved, falls back to unsaved DB associates only (not 0-expected extras).
  assert.deepEqual(
    selectAssociatesForAddAll(mixed, ["101", "102"]).map((r) => r.providerEmployeeId),
    ["103"]
  );
});
