import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createChallanDocumentProof,verifyChallanDocumentProof} from './challan-document-proof.ts';
test('document delegation is restricted to a single challan and expires after 60 seconds',()=>{
 const secret='a'.repeat(48),company='00000000-0000-0000-0000-000000000001',id='challan-one',now=1700000000000;
 const proof=createChallanDocumentProof(secret,company,id,now);
 assert.deepEqual(verifyChallanDocumentProof(secret,proof,id,now),{company});
 assert.equal(verifyChallanDocumentProof(secret,proof,'another-challan',now),null);
 assert.equal(verifyChallanDocumentProof('b'.repeat(48),proof,id,now),null);
 assert.equal(verifyChallanDocumentProof(secret,proof,id,now+61000),null);
 assert.equal(verifyChallanDocumentProof(secret,proof,id,now-61000),null);
 assert.equal(verifyChallanDocumentProof(secret,proof+'.extra',id,now),null);
 assert.equal(verifyChallanDocumentProof(secret,proof.replace(proof[0],'x'),id,now),null);
 assert.throws(()=>createChallanDocumentProof('',company,id,now),/configured/);
});
