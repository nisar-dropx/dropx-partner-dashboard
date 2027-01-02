import assert from "node:assert/strict";
import {test} from "node:test";
import {calculateMileage, mileageLabel, byExpenseDay, validateDays, proofKind, validProofTarget, validateTravelMode} from "./expense-day.ts";

test("distance rather than user-entered amount sets mileage", () => {
  assert.deepEqual(calculateMileage("bike",0,"21.5"),{vehicle:"bike",opening:0,closing:21.5,rate:3,distance:21.5,amount:64.5});
  const car=calculateMileage("car","1510.2","1512.205");
  assert.equal(car.amount,18.05);
  assert.match(mileageLabel(car),/1510.2 → 1512.205 km · 2.005 km × ₹9/);
});
test("readings cannot be absent, reversed, negative, malformed or equal", () => {
  for(const start of ["", null, undefined, -1,10,11,NaN,Infinity,"1e0","4.1234"]) assert.throws(()=>calculateMileage("bike",start,10));
  assert.throws(()=>calculateMileage("bike",1,""));
});
test("the car option cannot be submitted by an ineligible person or as an unrelated expense", () => {
  assert.throws(()=>validateTravelMode("TRAVEL","car",false));
  assert.throws(()=>validateTravelMode("FOOD","car",true));
  assert.throws(()=>validateTravelMode("TRAVEL","",true));
  assert.throws(()=>validateTravelMode("OWN_CAR_MILEAGE","",false));
  validateTravelMode("TRAVEL","car",true);
  validateTravelMode("LOCAL_CONVEYANCE","bike",false);
  validateTravelMode("TRAVEL","fare",false);
});
test("one daily odometer pair, multiple other lines, real trip dates",()=>{
  const item={expenseDate:"2026-12-06",mileage:calculateMileage("bike",10,20)};
  validateDays([item,{expenseDate:item.expenseDate}]);
  assert.throws(()=>validateDays([item,item]));
  assert.throws(()=>validateDays([item],"2026-12-07"));
  assert.throws(()=>validateDays([{expenseDate:"2026-02-30"}]));
});
test("existing line data is grouped by date with exact totals",()=>{
  const lines=[[10,500],[6,500],[6,300],[7,300],[10,300]].map(([day,amount])=>({expense_date:"2026-12-"+String(day).padStart(2,"0"),amount}));
  assert.deepEqual(byExpenseDay(lines).map(d=>[d.date,d.paise/100]),[["2026-12-06",800],["2026-12-07",300],["2026-12-10",800]]);
});
test("separate opening, closing and bill links",()=>{
  assert.equal(proofKind("Opening-2027-01-02-1.pdf"),"opening");
  assert.equal(proofKind("Closing-2027-01-02-2.pdf"),"closing");
  assert.equal(proofKind("Bill-2027-01-02-3.pdf"),"bill");
  assert.equal(validProofTarget("closing",false),false);
  assert.equal(validProofTarget("opening",true),true);
  assert.equal(validProofTarget("bill",false),true);
});
