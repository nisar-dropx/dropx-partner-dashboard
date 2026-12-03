import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertOriginalChallanPdf,challanAttachmentId} from './challan-attachments.ts';
test('Official PDF never falls back to camera photo',()=>{
 assert.equal(challanAttachmentId({drive_file_id:'camera'},true),null);
 assert.equal(challanAttachmentId({drive_file_id:'camera'},false),'camera');
 assert.equal(challanAttachmentId({drive_file_id:'camera',official_pdf_file_id:'official'},true),'official');
 assert.equal(challanAttachmentId(null,true),null);
 assert.throws(()=>assertOriginalChallanPdf(new Uint8Array([255,216,255]),'application/pdf'),/original PDF/);
 assert.throws(()=>assertOriginalChallanPdf(new TextEncoder().encode('%PDF-1.7'),'image/jpeg'),/original PDF/);
 assert.throws(()=>assertOriginalChallanPdf(new Uint8Array(4*1024*1024+1),'application/pdf'),/4 MB/);
 assert.doesNotThrow(()=>assertOriginalChallanPdf(new TextEncoder().encode('%PDF-1.7'),'application/pdf'));
});
