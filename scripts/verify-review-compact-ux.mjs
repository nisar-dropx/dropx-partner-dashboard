import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import ts from 'typescript';
const require=createRequire(import.meta.url), React=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
function compile(path,deps={}){const out={};new Function('require','exports',ts.transpileModule(read(path),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText)(name=>deps[name]??require(name),out);return out;}
const details=compile('src/components/review-details.tsx');
let focused=false;
const native={open:true,querySelector:()=>({focus:()=>{focused=true;}})};
const input={value:'unsaved reason',closest:()=>native};
details.closeReviewDetails(input);
assert.equal(native.open,false);assert.equal(focused,true);assert.equal(input.value,'unsaved reason');
native.open=true;let stopped=false;
details.ReviewDetails({children:'body'}).props.onKeyDown({target:input,key:'Escape',preventDefault(){},stopPropagation(){stopped=true;}});
assert.equal(native.open,false);assert.equal(stopped,true,'nested Escape does not also close an outer panel');
const component=compile('src/components/performance-connections.tsx',{
  '@/components/review-details':details,
  '@/app/ops-pulse/performance/actions':{savePerformanceConnection(){}},
  '@/components/review-action-form':{ReviewActionForm:({children,...props})=>React.createElement('form',{className:props.className},children)},
  '@/components/performance-trends':{TrendButton:()=>null}
});
const html=renderToStaticMarkup(React.createElement(component.PerformanceConnections,{connections:[{id:'a',version:1,label:'Vehicle 1',arrival_at:'2026-09-09T07:35:00+05:30',unloading_at:'2026-09-09T08:25:00+05:30',clearance_at:'2026-09-09T09:00:00+05:30'}],date:'2026-09-09',stationCode:'GDRD',canEdit:true,shipmentCount:1234}));
assert.ok(html.includes('Arrived 07:35 · Unloaded 08:25'));
assert.ok(html.includes('Shipment count: 1,234'),'Vehicle section shows the Review Desk daily shipment count');
assert.ok(!/clearance|Vehicle cleared|09:00/.test(html),'retired field absent from summary, read and edit views');
assert.ok(!/<details[^>]+open/.test(html),'existing vehicles start collapsed');
assert.ok(html.includes('Close Vehicle 1 timings')&&html.includes('aria-controls="review-new-vehicle"'));
const requiredVehicle=renderToStaticMarkup(React.createElement(component.PerformanceConnections,{connections:[],date:'2026-09-09',stationCode:'GDRD',canEdit:true,shipmentCount:null}));
assert.ok(requiredVehicle.includes('Vehicle 1 · required')&&requiredVehicle.includes('Save both timings before a manager can complete this review.'),'Vehicle 1 is present and clearly required before completion');
const css=read('src/app/ops-pulse/performance/review-desk.css');
assert.ok(css.includes('position: static; width: auto; max-width: 100%'),'drilldowns stay inline');
assert.ok(css.includes('min-height: 44px')&&css.includes('overflow-x: auto'),'touch targets and contained mobile scrolling');
assert.ok(!read('src/lib/ops-pulse/review-trends-data.ts').includes('Last station clearance'));
const scorecard=compile('src/components/review-scorecard.tsx',{'@/components/review-details':details,'@/components/performance-trends':{TrendButton:()=>null}});
const renderScorecard = rows => {
  const { metrics, misses } = scorecard.buildReviewScorecard(rows);
  return renderToStaticMarkup(React.createElement(scorecard.ReviewScorecard, { metrics, missCount: misses.length }));
};
const missing = { key:'blank', short:'Unavailable', actual:null, target:.95, direction:'higher', severity:'neutral' };
const scorecardHtml = renderScorecard([
  {key:'pass',short:'Passing metric',actual:.98,target:.95,direction:'higher',severity:'green'},
  {key:'miss',short:'Missed metric',actual:.0237,target:.01,direction:'lower',severity:'red'},
  {key:'zero',short:'Zero reference',actual:0,target:null,direction:'higher',severity:'neutral'},
  missing
]);
assert.equal(renderScorecard([missing, {...missing,actual:NaN}]), '', 'no empty panel for a day without values');
assert.ok(scorecardHtml.includes('1 miss · 3 metrics') && !scorecardHtml.includes('Unavailable'));
assert.ok(scorecardHtml.includes('0.0%') && scorecardHtml.includes('Target ≤ 1.0%'));
const hawkeye = compile('src/lib/ops-pulse/hawkeye.ts');
const policy = compile('src/lib/ops-pulse/performance-source-policy.ts');
const trends = compile('src/lib/ops-pulse/review-trends.ts', {'./hawkeye':hawkeye,'./performance-source-policy':policy});
const dates = ['2026-09-01','2026-09-02','2026-09-03','2026-09-04'];
const facts = [
  {'Invalid Scans%':2.37,'AFN Std DEA%':98,'AFN Prem DEA%':0,'EMD%':' '},
  {'Invalid Scans%':1},
  {'Invalid Scans%':null,'EMD%':''}
].map((metrics,i)=>({report_date:dates[i],source_type:policy.ACTIVE_DAILY_PERFORMANCE_SOURCE,values_json:{metrics}}));
const invalidKey = hawkeye.hawkeyeTargetKey(hawkeye.hawkeyeMetricDefinitions.find(d=>d.short==='Invalid scans'));
const series = trends.performanceTrendSeries(dates,facts,[{metricKey:invalidKey,target:.01,direction:'lower'}]);
assert.deepEqual(series.find(s=>s.key==='metric_health').points.map(p=>p.value),[2,1,null,null],
  'health uses only imported values, keeps zeros, respects the maximum and leaves gaps');
assert.ok(scorecardHtml.includes('Passing metric')&&scorecardHtml.includes('Missed metric'),'one scorecard shows passing metrics and misses together');
assert.ok(!scorecardHtml.includes('Needs attention')&&!scorecardHtml.includes('Scorecard view'),'no redundant scorecard switch');
const action=read('src/app/ops-pulse/performance/actions.ts').split('export async function savePerformanceConnection')[1].split('/** Explicit exception')[0];
assert.ok(!action.includes('text(data, "clearance")'));
const migration=read('supabase/migrations/20260910142408_retire_review_vehicle_clearance.sql');
const requiredVehicleMigration=read('supabase/migrations/20260928200000_require_review_vehicle_details.sql');
assert.ok(requiredVehicleMigration.includes('ops_assert_review_vehicle_details')&&requiredVehicleMigration.includes('ops_guard_review_vehicle_completion')&&requiredVehicleMigration.includes('ops_guard_review_vehicle_close'),'database completion and final-close paths require a saved Vehicle 1');
const requiredEmdMigration=read('supabase/migrations/20260928210000_require_review_emd_input.sql');
assert.ok(requiredEmdMigration.includes('ops_assert_review_station_inputs')&&requiredEmdMigration.includes('emd_noon_pct is not null'),'database completion also requires EMD at 12 p.m.');
const storeHealthSkipMigration=read('supabase/migrations/20261023100000_store_health_skip_vehicle_emd_gates.sql');
assert.ok(storeHealthSkipMigration.includes("qc_store_health_daily")&&storeHealthSkipMigration.includes('ops_guard_review_vehicle_completion')&&storeHealthSkipMigration.includes('ops_guard_review_vehicle_close'),'Store Health reviews skip Vehicle 1 / EMD completion gates');
assert.ok(read('src/components/performance-review-desk.tsx').includes('requiresVehicleAndEmd')&&read('src/components/performance-review-desk.tsx').includes('STORE_HEALTH_DAILY_SOURCE'),'Review Desk treats Vehicle/EMD as optional for Store Health');
assert.ok(read('src/components/performance-noon-emd.tsx').includes('metric="emd"'),'EMD has a direct history control alongside vehicle timings');
assert.ok(read('src/components/performance-trends.tsx').includes('Download Vehicle + EMD Excel'),'station history offers a combined workbook');
const stationReport=read('src/app/api/ops-pulse/performance/station-inputs-report/route.ts');
assert.ok(stationReport.includes('name: "Vehicle and EMD"')&&stationReport.includes('"Shipment count"')&&stationReport.includes('EMD: point("emd", date)'),'station workbook has one combined daily Vehicle and EMD sheet');
assert.ok(!migration.includes('clearance_at=')&&!migration.includes('delete from'));
console.log('PASS compact Review Desk: retired field, closed vehicle rows, close/Escape/focus, preserved drafts, mobile targets and inline panels.');
