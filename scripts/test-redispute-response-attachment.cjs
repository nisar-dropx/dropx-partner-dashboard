const ts=require('typescript'),fs=require('fs'),path=require('path'),assert=require('node:assert/strict');
let actor='reviewer',manager=true,allowed=true,enabled=true,status='approved',linked=new Set(['T1','T2']),stored=null,uploads=0;
function query(table){const filters={};const q={select(){return q},eq(k,v){filters[k]=v;return q},in(){return q},contains(k,v){filters[k]=v;return q},async limit(){return {data:linked.has(filters.case_key)&&filters.company_id==='C'&&filters.tracking?.details?.response_attachment_id===stored?.id?[{id:'event'}]:[],error:null}},async maybeSingle(){return {data:table==='nl_case_response_windows'?{enabled,workflow_status:status}:filters.company_id==='C'&&filters.id===stored?.id?stored:null,error:null}},async insert(row){stored=row;return {error:null}}};return q;}
function load(file){file=path.resolve(file);if(!path.extname(file))file+='.ts';const m={exports:{}};new Function('require','module','exports',ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(id=>{
 if(id.endsWith('/nl-recovery-context'))return{recoveryContext:async(month,key)=>{if(!allowed||key==='outside')throw Error('Access denied');return{auth:{userId:actor},scope:{company:'C'},caseKey:key};}};
 if(id.endsWith('/loss-recovery-controls'))return{mayActivateRedispute:()=>manager};
 if(id.endsWith('/upload'))return{uploadOpsProof:async({file})=>{uploads++;return{file_name:file.name,content_type:file.type,storage_bucket:'private',storage_path:'C/nl-redispute/file',file_size:file.size};}};
 if(id.endsWith('/supabase-admin'))return{supabaseAdmin:{from:query,storage:{from:()=>({download:async()=>({data:new Blob(['image'],{type:'image/png'}),error:null}),remove:async()=>({})})}}};
 return require(id);
},m,m.exports);return m.exports;}
(async()=>{
 const api=load('src/app/api/ops-pulse/losses/case-response/attachment/route.ts');const url='https://ops.dropxlogistics.com/api/ops-pulse/losses/case-response/attachment';
 const post=async(type='image/png',origin='https://ops.dropxlogistics.com')=>{const f=new FormData();f.set('month','2026-09');f.set('case','T1');f.set('file',new File(['image'],'response.png',{type}));return api.POST(new Request(url,{method:'POST',headers:{origin},body:f}));};
 assert.equal((await post('text/html')).status,400);assert.equal((await post('image/png','https://evil.example')).status,400);manager=false;assert.equal((await post()).status,400);manager=true;status='awaiting_station';assert.equal((await post()).status,400);status='returned';assert.equal((await post()).status,400);status='awaiting_review';assert.equal(uploads,0);
 assert.equal((await post()).status,200);assert.equal(uploads,1);status='approved';
 const get=key=>api.GET(new Request(url+'?'+new URLSearchParams({month:'2026-09',case:key,id:stored.id})));
 assert.equal((await get('T1')).status,200,'Uploader can preview before final decision');
 actor='station';manager=false;
 assert.equal((await get('T1')).status,200);assert.equal((await get('T2')).status,200,'One stored file is visible in both linked TID histories');
 assert.equal((await get('T3')).status,403,'Another accessible but unlinked TID cannot expose the file');assert.equal((await get('outside')).status,403,'Station access enforced before file access');
 linked.clear();assert.equal((await get('T1')).status,403,'Unsubmitted uploads are private to uploader');allowed=false;assert.equal((await get('T1')).status,403);
 const history=fs.readFileSync('src/lib/ops-pulse/loss-pid-history.ts','utf8');assert.match(history,/responseAttachment/);assert.match(fs.readFileSync('src/components/loss-pid-timeline.tsx','utf8'),/Amazon final response/);
 console.log('PASS: shared upload once, manager-only write, submitted evidence gate, origin/type checks, scoped per-TID station history, uploader-only preview and unlinked file denial');
})().catch(e=>{console.error(e);process.exitCode=1;});
