import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const dir = path.dirname(fileURLToPath(import.meta.url));
function load(relative) {
  const source = fs.readFileSync(path.join(dir, relative), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: relative
  });
  const module = { exports: {} };
  // eslint-disable-next-line no-new-func
  new Function("exports", "module", "require", outputText)(module.exports, module, (id) => {
    if (id === "./approval-designation-labels") return load("approval-designation-labels.ts");
    throw new Error(`Unexpected import ${id}`);
  });
  return module.exports;
}

const {
  classifyResignationTier,
  planResignationSeats,
  resolveResignationSeats
} = load("exit-resignation-route.ts");

test("Cluster Manager resignations stop at Head Operations, not National Head", () => {
  const tier = classifyResignationTier({ code: "CLM", name: "Cluster Manager" });
  assert.equal(tier, "mid");
  const seats = planResignationSeats(tier);
  const { resolved } = resolveResignationSeats({
    seats,
    chain: [
      {
        userId: "inayath",
        name: "INAYATH SHAIK",
        positionTitle: "Head Operations- Last Mile",
        designation: { code: "HLM", name: "Head Operations- Last Mile" }
      },
      {
        userId: "abdul",
        name: "ABDUL GAFOOR",
        positionTitle: "National Head",
        designation: { code: "NH", name: "National Head" }
      }
    ]
  });
  const managerSeat = resolved.find((row) => row.status === "resolved" && row.approverSource === "reporting_manager");
  assert.equal(managerSeat?.assignedUserId, "inayath");
});

const seat = (userId, code, name, extra = {}) => ({ userId, name: userId, designation: { code, name }, ...extra });
const nationalHead = seat("abdul", "NH", "National Head");
const partner = seat("jamsheer", "MANAGING_PARTNER", "Managing Partner");
const managersFor = (requester, chain) => resolveResignationSeats({
  seats: planResignationSeats(classifyResignationTier(requester)),
  chain
}).resolved.filter((row) => row.status === "resolved" && row.approverSource === "reporting_manager").map((row) => row.assignedUserId);

test("store teams go to their own manager first, then the next manager, not straight to National Head", () => {
  const picker = { code: "PC", name: "Picker" };
  const storeManager = { code: "SM", name: "Store Manager" };
  assert.deepEqual(managersFor(picker, [
    seat("nikhil", "SM", "Store Manager"), seat("anand", "CM", "City Manager"), nationalHead, partner
  ]), ["nikhil", "anand"]);
  assert.deepEqual(managersFor(storeManager, [seat("shazaib", "SM", "Store Manager"), nationalHead, partner]), ["shazaib", "abdul"]);
  assert.deepEqual(managersFor(storeManager, [seat("anand", "CM", "City Manager"), nationalHead, partner]), ["anand", "abdul"]);
});

test("a Shift Incharge or Team Lead does not review; the manager above them does", () => {
  assert.deepEqual(managersFor({ code: "PC", name: "Picker" }, [
    seat("vishal", "SIC", "Shift Incharge"), seat("shazaib", "SM", "Store Manager"), nationalHead, partner
  ]), ["shazaib", "abdul"]);
});

test("every dark-store floor role gets Store Manager, then City Manager, then HR", () => {
  for (const requester of [
    { code: "PC", name: "Picker" }, { code: "PTPC", name: "Part Time Pickers" }, { code: "QC", name: "Quality Controller" },
    { code: "SIC", name: "Shift Incharge" }, { code: "SI", name: "Store Incharge" },
    { code: "PE", name: "Process Expert" }, { code: "HK_P", name: "House Keeping" }
  ]) {
    assert.equal(classifyResignationTier(requester), "floor", requester.code);
    assert.deepEqual(planResignationSeats("floor").map((row) => row.kind), ["reporting_manager", "second_manager", "hr"]);
    assert.deepEqual(managersFor(requester, [
      seat("prithivraj", "SI", "Store Incharge"), seat("arun", "SM", "Store Manager"), seat("muthu", "CM", "City Manager"), nationalHead, partner
    ]), ["arun", "muthu"], requester.code);
  }
});

test("a direct operations head completes the manager review and the Managing Partner is never a second step", () => {
  const teamLead = { code: "TL", name: "Team Lead" };
  assert.deepEqual(managersFor(teamLead, [seat("inayath", "HLM", "Head Operations- Last Mile"), nationalHead, partner]), ["inayath"]);
  assert.deepEqual(managersFor({ code: "SM", name: "Store Manager" }, [nationalHead, partner]), ["abdul"]);
});

test("a non-operations manager is no longer dropped from the route", () => {
  assert.deepEqual(managersFor({ code: "ACE", name: "Accounts Executive" }, [seat("nisar", "FINMGR", "Finance Manager"), partner]), ["nisar"]);
});

test("station staff keep the station manager and the operations head above, without repeating a cover", () => {
  const ssa = { code: "SSA", name: "Station Support Associate" };
  const station = (userId, code) => seat(userId, code, "Station approval", { stationApprovalManager: true });
  assert.deepEqual(managersFor(ssa, [station("inayath", "HLM"), nationalHead, partner]), ["inayath", "abdul"]);
  assert.deepEqual(managersFor(ssa, [station("himansu", "CLM"), seat("sujan", "AOM", "Area Operations Manager"), nationalHead]), ["himansu", "sujan"]);
  assert.deepEqual(managersFor(ssa, [station("abdul", "HLM"), nationalHead, partner]), ["abdul"]);
});

test("National Head still matches when no Head Operations sits above the requester", () => {
  const seats = planResignationSeats("mid");
  const { resolved } = resolveResignationSeats({
    seats,
    chain: [
      {
        userId: "abdul",
        name: "ABDUL GAFOOR",
        designation: { code: "NH", name: "National Head" }
      }
    ]
  });
  const managerSeat = resolved.find((row) => row.status === "resolved" && row.approverSource === "reporting_manager");
  assert.equal(managerSeat?.assignedUserId, "abdul");
});
