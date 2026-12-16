import test from 'node:test';
import assert from 'node:assert/strict';
import {stationAttendanceLinks} from './linked-station-attendance.ts';

const base={id:'a',modelCode:'EDSP',provider_id:'p',is_active:true};
const xpt={...base,id:'x',parent_station_id:'a',modelCode:'XPT'};
const links=stationAttendanceLinks([base,xpt,{...xpt,id:'y'},{...xpt,id:'z',provider_id:'other'},{...xpt,id:'i',is_active:false}]);
test('only an active direct link within a provider can be labelled as a linked punch',()=>{
  assert.deepEqual([...links.get('a')],['x','y']);
  assert.deepEqual([...links.get('x')],['a']);
  assert.equal(links.has('z'),false);
  assert.equal(links.has('i'),false);
});
