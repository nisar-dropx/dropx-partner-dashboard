import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const module={exports:{}};
new Function('exports',ts.transpileModule(readFileSync(new URL('./driver-exceptions.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(module.exports);
const {exceptionReasons,exceptionStatus,remarkedPerson,filterExceptions,filterOptions,emptyFilters,withinResolutionScope}=module.exports;
const row={id:'a',request_no:'REQ1',name:'ASHRAF NH',dropx_id:'DF1267',station:'QLDA',home_station:'KLZA',station_eligible:false,work_date:'2026-11-20',active:true,review:null,history:[],attendance:[],production:[],region:'KL',clusters:['Vishal'],remarks:'REGULAR DRIVER ABHINAV ON LEAVE'};
test('Wrong station and remark conflict are flags, not proof; work and punches stay separate',()=>{
 assert.deepEqual(exceptionReasons(row),['station','name']);
 assert.deepEqual(exceptionReasons({...row,station_eligible:true,name:'ABHINAV K',attendance:[{status:'P',punches:1}],production:[{}]}),['attendance','work']);
 assert.equal(remarkedPerson('REGULAR DRIVER ON LEAVE'),null);
 for(const text of ['The driver is on leave due to a medical issue.','Regular driver was on leave','Driver is currently on leave','Driver will be working as a DA using the ID of a staff member who is on leave','We have arranged an additional driver as our regular driver is on leave'])assert.equal(remarkedPerson(text),null,text);
 assert.deepEqual(exceptionReasons({...row,station_eligible:true,name:'SUJITHLAL',remarks:'Regular driver SUJITH LAL on leave'}),[]);
 assert.equal(remarkedPerson('Driver name: JISHNU. REGULAR DRIVER SOORAJ MONU ON LEAVE'),'sooraj monu');
 assert.equal(exceptionStatus(row),'open');assert.equal(exceptionStatus({...row,review:{decision:'awaiting'}}),'awaiting');assert.equal(exceptionStatus({...row,review:{decision:'retain'}}),'resolved');assert.equal(exceptionStatus({...row,active:false}),'resolved');
});
test('Facets use other filters, preserve zero-match selections, search DA names and IDs across all pages',()=>{
 const rows=[row,{...row,id:'b',name:'HARI',dropx_id:'DF222',station:'KGQE',region:'AP',clusters:['Anil'],work_date:'2026-12-01'}];
 const filters={...emptyFilters(),region:['KL']};
 assert.deepEqual(filterOptions(rows,filters,'','all','station').map(x=>x.value),['QLDA']);
 assert.equal(filterExceptions(rows,filters,'ashraf','all').length,1);
 assert.equal(filterExceptions(rows,filters,'df222','all').length,0);
 filters.station=['KGQE'];assert.equal(filterExceptions(rows,filters,'','all').length,0);
 assert.deepEqual(filterOptions(rows,filters,'','all','station').map(x=>x.value),['KGQE','QLDA']);
 filters.region=['KL','AP'];assert.equal(filterExceptions(rows,filters,'','all').length,1);
 const many=Array.from({length:50},(_,i)=>({...row,id:String(i)})).concat(rows[1]);
 assert.ok(filterOptions(many,emptyFilters(),'','all','station').some(x=>x.value==='KGQE'));
});
test('Every affected station needs current user AND finance-seat scope',()=>{
 assert.equal(withinResolutionScope(['QLDA','KLZA'],{hasAllLocationAccess:false,locationScopeIds:['QLDA']},{allowed:true,all:true,stations:[]}),false);
 assert.equal(withinResolutionScope(['QLDA','KLZA'],{hasAllLocationAccess:true,locationScopeIds:[]},{allowed:true,all:false,stations:['QLDA']}),false);
 assert.equal(withinResolutionScope(['QLDA'],{hasAllLocationAccess:true,locationScopeIds:[]},{allowed:false,all:true,stations:[]}),false);
 assert.equal(withinResolutionScope(['QLDA','KLZA'],{hasAllLocationAccess:true,locationScopeIds:[]},{allowed:true,all:true,stations:[]}),true);
});
