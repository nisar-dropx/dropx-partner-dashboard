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

import {biometricAttendanceStation} from './linked-station-attendance.ts';
test('onsite biometric follows the captured device once, preserving explicit decisions and other roles',()=>{
 const row={in_time:'06:20',punch_count:1,status:'P',work_mode:'onsite',location_id:'legacy',punch_in_location_id:'current'};
 assert.equal(biometricAttendanceStation(row,true),'current');
 assert.equal(biometricAttendanceStation(row,false),'legacy');
 for(const patch of [{manual_in_request_id:'manual'},{in_source:'manual_regularization'},{work_mode:'business_trip'},{in_time:null},{status:'A'},{punch_count:0},{punch_in_location_id:null}])
  assert.equal(biometricAttendanceStation({...row,...patch},true),'legacy');
});
