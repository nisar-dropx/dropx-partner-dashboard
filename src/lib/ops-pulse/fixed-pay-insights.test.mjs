import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
const m={exports:{}};
new Function('exports','module',ts.transpileModule(readFileSync(new URL('./fixed-pay-insights.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(m.exports,m);
const {fixedPayRows,filterFixedPay,fixedPayChoices,fixedPayTotals}=m.exports;
const clear=()=>({region:[],cluster:[],code:[],payType:[]});
const row=(worker,station,extras={})=>({worker_id:worker,name:worker,dropx_id:worker,station_code:station,cohort:'guarantee',pay_type:'FIXED',provider_ids:[],work_dates:['2026-11-01'],cost_dates:[],periods:[],salary:100,variable:0,fuel:0,deliveries:10,customer_returns:0,...extras});
const locs=[{code:'A',name:'Alpha',region:'KL',cluster:'Manager A'},{code:'B',name:'Beta',region:'AP',cluster:'Manager B'}];
test('only fixed/MG rows in permitted stations enter the view',()=>{
 const r=fixedPayRows([row('1','A'),row('2','B',{cohort:'variable'}),row('3','PRIVATE')],locs);
 assert.equal(r.length,1);assert.equal(r[0].stationName,'Alpha');
});
test('facets use other selections and search, preserving selected zero matches',()=>{
 const r=fixedPayRows([row('1','A'),row('2','B')],locs);
 const f={...clear(),region:['KL'],code:['B']};
 assert.equal(filterFixedPay(r,f,'').length,0);
 assert.deepEqual(fixedPayChoices(r,f,'','code'),['A','B']);
 assert.deepEqual(fixedPayChoices(r,{...clear(),region:['KL']},'','cluster'),['Manager A']);
 assert.equal(filterFixedPay(r,clear(),'alpha').length,1);
 assert.equal(filterFixedPay(r,{...clear(),region:['KL','AP']},'').length,2);
});
test('weighted CPS includes returns, excludes van rent and deduplicates workers and days',()=>{
 const r=fixedPayRows([row('1','A',{salary:100,van:999,deliveries:0}),row('1','A',{pay_type:'MG',salary:200,deliveries:20,customer_returns:10}),row('2','B',{salary:300,deliveries:10})],locs);
 const t=fixedPayTotals(r);assert.equal(t.cost,600);assert.equal(t.cps,15);assert.equal(t.associates,2);assert.equal(t.workDays,2);assert.equal(t.noVolume,0);
});
test('missing inputs and zero volume never appear as zero CPS',()=>{
 assert.equal(fixedPayTotals(fixedPayRows([row('1','A',{pending_fixed_dates:['2026-11-01']})],locs)).cps,null);
 const t=fixedPayTotals(fixedPayRows([row('1','A',{deliveries:0})],locs));assert.equal(t.cps,null);assert.equal(t.noVolume,1);
});
test('facets include choices beyond the first display page',()=>{
 const r=fixedPayRows(Array.from({length:120},(_,i)=>row(String(i),i===119?'B':'A')),locs);
 assert.deepEqual(fixedPayChoices(r,clear(),'','code'),['A','B']);
});

const {fixedPayGroups,filterFixedGroups,sortFixedGroups,fixedPayFacet,fixedPayReasons}=m.exports;
test('station and associate view retain weighted totals, numeric ranges and missing CPS last',()=>{
 const data=fixedPayRows([row('1','A',{salary:400}),row('2','A',{salary:200,customer_returns:5}),
   row('3','B',{pending_fixed_dates:['2026-11-01']})],locs);
 const stations=fixedPayGroups(data,'station'), people=fixedPayGroups(data,'associate');
 assert.equal(stations.length,2);
 assert.equal(people.length,3);
 assert.equal(stations[0].associates,2);
 assert.equal(stations[0].cps,24);
 assert.equal(stations[0].cost,600);
 const cols={ranges:{cost:{min:'500',max:'600'}}};
 assert.deepEqual(filterFixedGroups(stations,cols).map(g=>g.label),['A']);
 assert.deepEqual(filterFixedGroups(people,cols),[]);
 assert.deepEqual(fixedPayFacet(data,clear(),'','region','station',cols),['KL']);
 assert.deepEqual(filterFixedGroups(people,{status:'Needs input'}).map(g=>g.label),['3']);
 assert.deepEqual(filterFixedGroups(people,{station:'A',label:'2'}).map(g=>g.label),['2']);
 for(const descending of [true,false]) {
   const sorted=sortFixedGroups(people,{key:'cps',descending});
   assert.equal(sorted.at(-1).label,'3');
   assert.equal(sorted[0].label,descending?'1':'2');
 }
});
test('reasons retain dates without double counting repeated evidence',()=>{
 const day='2026-11-01';
 const r=row('1','A',{pending_fixed_dates:[day],pending_by_date:{[day]:['Hours missing','Fuel pending']}});
 assert.deepEqual(fixedPayReasons([r,r]),[{reason:'Hours missing',dates:[day]},{reason:'Fuel pending',dates:[day]}]);
 assert.match(fixedPayReasons([{...r,pending_by_date:undefined}])[0].reason,/unavailable/);
});

test('Excel round-trip preserves filtered totals, literal IDs, issue dates and production evidence', async()=>{
 const XLSX = await import('xlsx');
 function compile(file, dependencies) {
   const mod={exports:{}};
   const {outputText}=ts.transpileModule(readFileSync(new URL(file,import.meta.url),'utf8'),{
     compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true},
   });
   new Function('exports','module','require',outputText)(mod.exports,mod,key=>dependencies[key]);
   return mod.exports;
 }
 const style = compile('../styled-report-workbook.ts',{jszip:(await import('jszip')).default});
 const {fixedPayWorkbook} = compile('./fixed-pay-workbook.ts',{
   xlsx:XLSX,'../styled-report-workbook':style,'./fixed-pay-insights':m.exports,
 });
 const date='2026-11-01';
 const selected = fixedPayRows([
   row('001','A',{provider_ids:['001234567890123456'],work_bases:['attendance'],customer_returns:2,
     periods:[{from:date,to:date,card_from:date,source:'Card',salary:100,variable:0,fuel:0,van:10,deliveries:10,customer_returns:2,
       rates:[{label:'Fixed',basis:'daily',rate:100}],
       production_details:[{label:'Delivery',reported_units:10,threshold_units:10,payable_units:0,rate:5,amount:0}]}]}),
   row('002','A',{work_bases:[],pending_fixed_dates:[date],pending_by_date:{[date]:['Missing hours']}}),
   row('999','B'),
 ],locs);
 const bytes=await fixedPayWorkbook(filterFixedPay(selected,{...clear(),code:['A']},''),date,date,date);
 const book=XLSX.read(bytes,{type:'array'});
 assert.deepEqual(book.SheetNames,['Overall','Stations','Associates','Needs input','Pay periods','Rate cards','Production']);
 const read=name=>XLSX.utils.sheet_to_json(book.Sheets[name]);
 assert.equal(read('Overall')[0].DAs,2);
 assert.equal(read('Stations')[0]['DA cost (₹)'],200);
 assert.equal(read('Stations')[0]['CPS (₹)'],undefined);
 assert.equal(read('Associates')[0]['DropX ID'],'001');
 assert.equal(read('Associates')[0]['Provider IDs'],'001234567890123456');
 assert.equal(read('Associates')[0]['CPS (₹)'],8.33);
 assert.equal(read('Needs input')[0]['Reason and next step'],'Missing hours');
 assert.equal(read('Needs input')[0].Date,date);
 assert.equal(read('Rate cards')[0]['Rate (₹)'],100);
 assert.equal(read('Production')[0]['Minimum deducted'],10);
 assert.ok(book.Sheets.Stations['!autofilter']);
 const [one]=selected;
 const dailyRow={...one,fixed_days:[{date,provider_ids:one.provider_ids,worked:true,work_basis:'attendance',
   salary:100,variable:0,fuel:0,deliveries:10,customer_returns:2,van:50,source:'Card',card_from:date}]};
 const dailyBook=XLSX.read(await fixedPayWorkbook([dailyRow],date,date,date),{type:'array'});
 const [line]=XLSX.utils.sheet_to_json(dailyBook.Sheets.Daily);
 assert.equal(line.Date,date);
 assert.equal(line['DA cost (₹)'],100);
 assert.equal(line['CPS (₹)'],8.33);
 assert.equal(line['Provider IDs'],'001234567890123456');
});

test('the expanded pay types preserve costs and count a DA only once in the station total',()=>{
 const data=fixedPayRows([row('1','A',{pay_type:'MG',variable:15,fuel:5}),row('1','A',{salary:75}),
   row('2','A',{salary:0,pending_fixed_dates:['2026-11-01']})],locs);
 const [station]=fixedPayGroups(data,'station');
 const types=m.exports.fixedPayByType(station.items);
 assert.deepEqual(types.map(t=>[t.type,t.cost,t.associates,t.pending]),[['MG',120,1,0],['FIXED',75,2,1]]);
 assert.equal(types.reduce((n,t)=>n+t.cost,0),station.cost);
 assert.equal(station.associates,2);
 assert.equal(station.workDays,2);
 assert.equal(station.cps,null);
 assert.equal(types[0].cps,12);
 assert.equal(types[1].cps,null);
 assert.deepEqual(m.exports.fixedPayByType([]),[]);
});

test('column filters combine location, cluster, shipment, component and provider ID criteria',()=>{
 const data=fixedPayRows([row('1','A',{provider_ids:['001234'],fuel:2,customer_returns:2}),
   row('1','A',{pay_type:'MG',provider_ids:['001235'],deliveries:0}),row('2','B')],locs);
 const stations=fixedPayGroups(data,'station'), people=fixedPayGroups(data,'associate');
 const cols={cluster:'manager a',ranges:{shipments:{min:'12',max:'12'},fuel:{min:'2'},variable:{max:'0'}}};
 assert.deepEqual(filterFixedGroups(stations,cols).map(g=>g.label),['A']);
 assert.deepEqual(filterFixedGroups(people,{station:'ALPHA',label:'001235'}).map(g=>g.label),['1']);
 assert.deepEqual(filterFixedGroups(people,{station:'B',label:'001235'}),[]);
 assert.deepEqual(sortFixedGroups(stations,{key:'cluster',descending:true}).map(g=>g.label),['B','A']);
 assert.deepEqual(fixedPayFacet(data,clear(),'','region','station',cols),['KL']);
});

test('column ordering uses displayed managers and keeps ready, no shipment and pending rows distinct',()=>{
 const locations=[{code:'A',name:'Alpha',region:'KL',cluster:'Head Operations · Zara'},
   {code:'B',name:'Beta',region:'AP',cluster:'Meera'}, {code:'C',name:'Gamma',region:'KL',cluster:'Anil'}];
 const rows=fixedPayRows([row('3','A',{deliveries:0}),row('1','B'),row('2','C',{pending_fixed_dates:['2026-11-01']})],locations);
 for (const view of ['station','associate']) {
   const groups=fixedPayGroups(rows,view);
   for (const descending of [true,false]) {
     const order=key=>sortFixedGroups(groups,{key,descending}).map(g=>g.station);
     assert.deepEqual(order('cluster'),descending?['A','B','C']:['C','B','A']);
     assert.deepEqual(order('pending'),descending?['C','A','B']:['B','A','C']);
     assert.deepEqual(order('station'),descending?['C','B','A']:['A','B','C']);
   }
 }
});

test('multi-select combines choices within a column and intersects columns without mixing identities',()=>{
 const data=fixedPayRows([row('1','A'),row('1','B'),row('2','A',{deliveries:0}),row('3','B',{pending_fixed_dates:['2026-11-01']})],locs);
 const groups=fixedPayGroups(data,'associate');
 const selected={station:['A','B'],pending:['No shipments','Needs input']};
 assert.deepEqual(filterFixedGroups(groups,{selected}).map(g=>g.id),['2|A','3|B']);
 assert.deepEqual(filterFixedGroups(groups,{selected:{cluster:['Manager A'],label:['1|A','1|B']}}).map(g=>g.id),['1|A']);
 assert.equal(filterFixedGroups(groups,{selected:{label:[],station:[],pending:[]}}).length,4);
});

test('day totals reconcile across pay types, providers, months, no-volume dates and missing inputs',()=>{
 const line=(date,salary,deliveries,overrides={})=>({date,salary,deliveries,customer_returns:0,variable:0,fuel:0,van:900,worked:true,provider_ids:['0001'],work_basis:'attendance',source:'Workforce',card_from:'2026-11-01',...overrides});
 const first='2026-11-30', second='2026-12-01', third='2026-12-03';
 const data=fixedPayRows([row('1','A',{salary:120,deliveries:12,customer_returns:2,variable:8,work_dates:[first,second],
   pending_fixed_dates:[second],pending_by_date:{[second]:['Missing KM']},
   fixed_days:[line(first,60,10,{customer_returns:2}),line(first,0,2,{variable:8,provider_ids:['0002']}),line(second,60,0)]}),
   row('1','A',{salary:25,deliveries:0,work_dates:[],pay_type:'People DA CTC',
     fixed_days:[line(first,15,0,{worked:false}),line(third,10,0,{worked:false})]})],locs);
 const days=fixedPayGroups(data,'day');
 assert.deepEqual(days.map(g=>g.label),[first,second,third]);
 assert.deepEqual(days.map(g=>g.cost),[83,60,10]);
 assert.deepEqual(days.map(g=>g.workDays),[1,1,0]);
 assert.deepEqual(days.map(g=>g.cps),[83/14,null,null]);
 assert.deepEqual(days.map(g=>g.status),['Ready','Needs input','No shipments']);
 assert.deepEqual(fixedPayReasons(days[1].items),[{reason:'Missing KM',dates:[second]}]);
 assert.equal(days.reduce((s,g)=>s+g.cost,0),fixedPayTotals(data).cost);
 assert.equal(fixedPayGroups(fixedPayRows([row('1','A')],locs),'day').length,0);
});
