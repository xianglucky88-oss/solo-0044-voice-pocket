import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '../server.mjs';
import { checks, fieldDocument } from './product-checks.mjs';

const storage=await mkdtemp(join(tmpdir(),'media-workflow-'));
let server;
async function open() { server=await start({port:0,storage}); }
async function close() { if (server?.listening) await new Promise(resolve=>server.close(resolve)); }
function get(path,options) { return fetch(`http://127.0.0.1:${server.address().port}${path}`,options); }
const send=(path,document)=>get(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(document)});
const read=async(response,status=200)=>{
  const body=await response.json(); assert.equal(response.status,status,JSON.stringify(body).slice(0,240)); return body;
};
try {
  await open();
  const {document,metadata}=await read(await get('/api/demo'));
  const preview=async(doc=document)=>read(await send('/api/preview',doc));
  const rejected=async doc=>read(await send('/api/preview',doc),422);
  const save=async(doc=document,status=201)=>read(await send('/api/library',doc),status);
  const asset=async id=>{
    const response=await get(`/api/library/${id}/asset`);
    assert.equal(response.status,200); assert.equal(response.headers.get('content-type'),metadata.asset);
    return Buffer.from(await response.arrayBuffer());
  };
  const actions={
    import:async()=>{
      assert.equal((await get('/')).status,200);
      assert.match(await (await get('/')).text(),new RegExp(metadata.title));
      await preview();
      const bad=await get('/api/preview',{method:'POST',headers:{'Content-Type':'application/json'},body:'{' });
      await read(bad,400); await rejected({});
    },
    freeze:async()=>{
      const [a,b]=await Promise.all([send('/api/library',document),send('/api/library',document)]);
      assert.deepEqual([a.status,b.status].sort(),[200,201]);
      const [first,second]=await Promise.all([a.json(),b.json()]);
      assert.equal(first.id,second.id);
      const rotated=Object.fromEntries(Object.entries(document).reverse());
      assert.equal((await save(rotated,200)).id,first.id);
    },
    download:async()=>{
      const {id}=await save(); const first=await preview();
      assert.equal((await asset(id)).toString('base64'),first.base64);
      await read(await get(`/api/library/${'a'.repeat(64)}/asset`),404);
    },
    reopen:async()=>{
      const {id}=await save(); await close(); await open();
      const record=await read(await get(`/api/library/${id}`));
      assert.equal(record.document.id,document.id);
      assert.equal(record.summary.id,document.id);
      assert.equal((await read(await get('/api/library')))[0].id,id);
    },
    integrity:async()=>{
      const {id}=await save();
      await writeFile(join(storage,`${id}.json`),'{}');
      await read(await get(`/api/library/${id}`),409);
      await read(await get(`/api/library/${id}/asset`),409);
    },
    channels:async()=>{
      await checks({document, preview, rejected}).channels();
      // Freezing keeps the mother source and the selection, and a reopened
      // version can be reselected without re-importing or re-trimming.
      const take=fieldDocument({reference:1});
      const frozen=await save(take);
      await close(); await open();
      const record=await read(await get(`/api/library/${frozen.id}`));
      assert.equal(record.document.tracks[0].wav,take.tracks[0].wav);
      assert.equal(record.document.tracks[0].trim,take.tracks[0].trim);
      assert.deepEqual(record.document.tracks[0].channels,[3]);
      assert.equal(record.document.tracks[0].reference,1);
      assert.deepEqual(record.document.tracks[1].channels,[4,2]);
      // Reselection uses the frozen draft, not a fresh import: only the channel
      // fields change, and the result is a new version.
      const reselected={...record.document,tracks:[
        {...record.document.tracks[0],channels:[3],reference:undefined},
        {...record.document.tracks[1],channels:[2,4]},
      ].map(track=>Object.fromEntries(Object.entries(track).filter(([,value])=>value!==undefined)))};
      const previewed=await preview(reselected);
      assert.equal(previewed.summary.activeWindows,20);
      assert.notEqual((await save(reselected,201)).id,frozen.id);
      // A bad draft leaves the current proof and the frozen version untouched.
      const latest=(await read(await get('/api/library'))).map(entry=>entry.id);
      await read(await send('/api/library',{...take,tracks:[{...take.tracks[0],channels:[9]}]}),422);
      assert.deepEqual((await read(await get('/api/library'))).map(entry=>entry.id),latest);
      assert.equal((await read(await get(`/api/library/${frozen.id}`))).document.tracks[0].reference,1);
    },
    ...checks({document, preview, rejected}),
  };
  const name=process.argv[2]??'proof';
  assert.ok(Object.hasOwn(actions,name),`Unknown workflow: ${name}`);
  await actions[name](); console.log(`Workflow ${name}: OK`);
} finally {
  await close(); await rm(storage,{force:true,recursive:true});
}
