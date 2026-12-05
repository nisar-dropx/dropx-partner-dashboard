import assert from 'node:assert/strict';import test from 'node:test';
import {payoutWhatsappState,payoutWhatsappCohortStatus,canResendPayoutWhatsapp} from './payout-whatsapp-status.ts';
import {matchesWorkforcePayoutFilters} from './workforce-payout-filters.ts';
test('Sent and Skipped are explicit outcomes; queued failed and uncertain are not mislabelled',()=>{
 for(const s of ['sent','delivered','read'])assert.equal(payoutWhatsappState(s),'Sent');
 for(const s of ['disabled','skipped'])assert.equal(payoutWhatsappState(s),'Skipped');
 for(const s of ['pending','sending','failed','uncertain',''])assert.equal(payoutWhatsappState(s),null);
 assert.equal(payoutWhatsappState('superseded',false),'Skipped');
 assert.equal(payoutWhatsappCohortStatus(['disabled','sent']),'sent');
 assert.equal(canResendPayoutWhatsapp('uncertain'),false);assert.equal(canResendPayoutWhatsapp('pending'),false);assert.equal(canResendPayoutWhatsapp('sent'),true);
});
test('WhatsApp filtering excludes unpublished rows and retains other filter conditions',()=>{
 const row={dropxId:'A',dropxStatus:'Active',name:'A',providerMemberId:'1',providerMemberName:'A',designation:'DA',location:'KOZA',provider:'Amazon',mappingStatus:'Mapped',status:'Payment published',paymentMethodBreakdown:[]};
 const filters={designations:[],locations:[],providers:[],methods:[],mappingStatuses:[],statuses:[],whatsappStatuses:['Sent']};
 assert.equal(matchesWorkforcePayoutFilters({...row,whatsappStatus:'Sent'},'',filters),true);
 assert.equal(matchesWorkforcePayoutFilters(row,'',filters),false);
 assert.equal(matchesWorkforcePayoutFilters({...row,whatsappStatus:'Skipped'},'',filters),false);
 assert.equal(matchesWorkforcePayoutFilters({...row,whatsappStatus:'Sent'},'',{...filters,locations:['OTHER']}),false);
});
