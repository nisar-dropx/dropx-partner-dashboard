const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const React = require('react');
const {renderToStaticMarkup} = require('react-dom/server');
const styles = new Proxy({}, {get:(_,key)=>String(key)});
function compile(file, mocks) {
  const m={exports:{}};
  new Function('require','module','exports',ts.transpileModule(fs.readFileSync(file,'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}
  }).outputText)(id=>id==='react'||id.startsWith('react/')?require(id):Object.hasOwn(mocks,id)?mocks[id]:require(id),m,m.exports);
  return m.exports;
}
const {LossPeriodClose} = compile('src/components/loss-period-close.tsx',{
  'next/navigation':{useRouter:()=>({refresh(){}})},'./nl-loss.module.css':styles
});
function report(component, view) {
 const key=component==='nl-live-report'?'NlLiveReport':'NlLossReport';
 const names=['LossStationTable','LossWorkbook','LossMultiFilter','NlLiveCases','NlLossCases','NlRecoveryDownloadButton','OpsLossCases','NlLossRefresh','LossHeader','NlViewSwitch'];
 const fake=new Proxy({}, {get:(_,key)=>key==='__esModule'?true:names.includes(key)?()=>null:undefined});
 const mocks=new Proxy({
   './nl-recovery-results':{NlRecoveryResults:({back})=>React.createElement('a',{href:back},'All station totals')},
   './loss-period-close':{LossPeriodClose},'./nl-loss.module.css':styles,
   'next/link':{__esModule:true,default:({children,...props})=>React.createElement('a',props,children)},
   './nl-loss-report':{LossHeader:()=>null,NlViewSwitch:()=>null,LOSSES_PATH:'/team-ops/losses'},
   '@/lib/ops-pulse/nl-loss':{ALL_PERIODS:'all'},
   '@/lib/ops-pulse/loss-list-controls':{lossFilterValues:v=>v?(v.startsWith('[')?JSON.parse(v):[v]):[]},
   '@/lib/ops-pulse/nl-loss-policy':{monthLabel:m=>m==='2026-09'?'September 2026':m},
   '@/lib/ops-pulse/date-format':{formatOpsDate:v=>v,formatOpsDateTime:v=>v},
   '@/lib/ops-pulse/nl-dispute-policy':{WINDOW_STAGES:[],STAGE_COPY:{},daysUntil:()=>1},
 },{get:(target,key)=>key in target?target[key]:fake,getOwnPropertyDescriptor:()=>({configurable:true,enumerable:true})});
 const C=compile(`src/components/${component}.tsx`,mocks)[key];
 return renderToStaticMarkup(React.createElement(C,{view,tabs:[],facts:[],ledgerReady:true}));
}
const view={ready:true,kind:'nl',stageView:'final',month:'2026-09',months:['2026-09'],stage:{stage:null},window:{},cluster:'',station:'',reason:'',phase:'',sort:'',clusterOptions:[],stations:[],reasons:[],totals:[],cases:[],closures:[],closureStations:['KLZA'],canApprove:true,periodOptions:[{value:'2026-09',label:'September 2026'}],periodParam:'month'};
test('actual NL Final report displays close control immediately after filters',()=>{
 const html=report('nl-live-report',view);
 assert.match(html,/Final submit \/ Close period/);
 assert.ok(html.indexOf('Final loss submission')>html.indexOf('</form>'));
 assert.match(html,/September 2026/);
});
test('NL Initial and unauthorized users do not get close control',()=>{
 assert.doesNotMatch(report('nl-live-report',{...view,stageView:'initial'}),/Final submit \/ Close period/);
 assert.doesNotMatch(report('nl-live-report',{...view,canApprove:false}),/Final submit \/ Close period/);
});
test('closed NL period shows read-only state and submitter, with no close button',()=>{
 const html=report('nl-live-report',{...view,closures:[{report:'nl',period:'2026-09',station_code:'KLZA',closed_by_name:'Jamsheer',closed_at:'2026-11-05T06:00:00Z'}]});
 assert.match(html,/closed · read-only/);assert.match(html,/Jamsheer/);assert.doesNotMatch(html,/Final submit \/ Close period/);
});
test('SLP Final also renders the same close control',()=>{
 assert.match(report('nl-loss-report',{...view,kind:'slp_final'}),/Final submit \/ Close period/);
});

test('NL and SLP multiple/all periods cannot close a batch of periods',()=>{
 for(const component of ['nl-live-report','nl-loss-report']) for(const month of ['all','["2026-09","2026-10"]']) {
   const html=report(component,{...view,kind:'slp_final',month,station:'KLZA'});
   assert.doesNotMatch(html,/Final submit \/ Close period/);
   assert.match(html,/Select one loss period/);
   assert.ok(html.includes(encodeURIComponent(month)),'Station back link retains all selected months');
 }
});

const {LossMonthTag}=compile('src/components/loss-case-row.tsx',{
 './nl-loss.module.css':{__esModule:true,default:styles},'./loss-shipment-history':{LossShipmentHistory:()=>null,lossUpdateTime:v=>v}
});
test('compact month tag distinguishes prior loss without a long visible date',()=>{
 const old=renderToStaticMarkup(React.createElement(LossMonthTag,{month:'2026-09',latestMonth:'2026-11',period:'Sep-Oct'}));
 assert.match(old,/earlierLossMonth/);assert.match(old,/>Sep ’26</);
 assert.match(old,/Original loss month: September 2026/);assert.match(old,/Source period: Sep-Oct/);
 const current=renderToStaticMarkup(React.createElement(LossMonthTag,{month:'2026-11',latestMonth:'2026-11'}));
 assert.doesNotMatch(current,/earlierLossMonth/);assert.match(current,/>Nov ’26</);
 assert.equal(renderToStaticMarkup(React.createElement(LossMonthTag,{month:'invalid'})),'');
});

test('one compact origin control filters both the station rows and TIDs, including downloads',()=>{
 const origin=compile('src/lib/ops-pulse/nl-recovery-origin.ts',{});
 let chosen=[];
 const out={};
 const code=ts.transpileModule(fs.readFileSync('src/components/nl-recovery-results.tsx','utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}
 }).outputText;
 const mocks={
  react:{useState:value=>[chosen,set=>{chosen=set;}]},
  './nl-loss.module.css':{__esModule:true,default:styles},'next/link':{__esModule:true,default:'a'},
  './loss-station-table':{LossStationTable:'table'},'./loss-workbook':{LossWorkbook:'workbook'},
  './nl-recovery-download-modal':{NlRecoveryDownloadButton:'download'},'./nl-live-cases':{NlLiveCases:'cases'},
  '@/lib/ops-pulse/loss-list-controls':{lossFilterValues:v=>[v]},'@/lib/ops-pulse/nl-recovery-origin':origin,
 };
 new Function('require','exports',code)(id=>mocks[id]||require(id),out);
 const facts=[{month:'2026-10',amount:5,recoverable:true},{month:'2026-09',amount:15,recoveryMonth:'2026-10',recoverable:true}];
 const cases=facts.map(f=>({...f,recoveryMonth:null,redispute:{recovery_cycle_month:f.recoveryMonth}}));
 const nodes=e=>!e?.props?[]:[e,...[e.props.children,e.props.headerControls].flat(Infinity).flatMap(nodes)];
 const ui=(station='TEST')=>nodes(out.NlRecoveryResults({v:{cases,station,month:'2026-10',showRedisputeBreakdown:true},facts,href:'/nl?month=2026-10',back:'/nl?month=2026-10',hasWorkbook:true}));
 const pick=(type,station)=>ui(station).find(e=>e.type===type).props;
 assert.deepEqual(ui().filter(e=>e.type==='input').map(e=>e.props.checked),[true,true]);
 pick('input').onChange();
 assert.deepEqual(pick('table').facts,[facts[1]]);
 assert.match(pick('table').href,/origin=2026-09/);
 assert.match(pick('workbook').query,/origin=2026-09/);
 assert.deepEqual(pick('cases').cases,[cases[1]]);
 assert.deepEqual(pick('download','').cases,[cases[1]]);
 pick('button').onClick();assert.equal(pick('cases').cases.length,2);
});
