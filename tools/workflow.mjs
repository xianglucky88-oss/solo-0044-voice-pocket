import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '../server.mjs';
import { decodeWave } from '../product/wave-read.mjs';
import { encodeWave } from '../product/wave-write.mjs';
import { checks } from './product-checks.mjs';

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
    sync:async()=>{
      await checks({document,preview,rejected}).sync();
      // Freeze a good version, then confirm a draft whose middle mark moves to
      // 800–802 ms (still inside the 500–1000 ms span) cannot align: the freeze
      // is refused, no version is added, and the previous version stays.
      const rate=48000;
      const take=encodeWave(Float64Array.from({length:rate*0.7},(_,i)=>Math.sin(i/40)*.3),null,rate).toString('base64');
      const aligned={id:'sync-draft',duration:1200,rate:48000,duck:{threshold:-60,depth:0,attack:0,release:0},tracks:[
        {id:'dialogue',bus:'voice',wav:take,start:500,length:500,gain:0,pan:0,source:{from:100,to:620},
         sync:[{source:200,program:[598,600]},{source:400,program:[794,796]},{source:600,program:[990,992]}]}]};
      const {id}=await save(aligned);
      const broken={...aligned,tracks:[{...aligned.tracks[0],
        sync:[{source:200,program:[598,600]},{source:400,program:[800,802]},{source:600,program:[990,992]}]}]};
      await read(await send('/api/library',broken),422);
      assert.deepEqual((await read(await get('/api/library'))).map(entry=>entry.id),[id]);
    },
    source:async()=>{
      // Freeze the spec's exact 48 kHz case so the worked numbers are verified
      // end to end through the real route.
      const rate=48000;
      const take=encodeWave(Float64Array.from({length:rate*0.7},(_,i)=>Math.sin(i/40)*.3),null,rate).toString('base64');
      const takeDoc={id:'sync-take',duration:1200,rate:48000,duck:{threshold:-60,depth:0,attack:0,release:0},tracks:[
        {id:'dialogue',bus:'voice',wav:take,start:500,trim:100,length:500,gain:0,pan:0,source:{from:100,to:620},
         sync:[{source:200,program:[598,600]},{source:400,program:[794,796]},{source:600,program:[990,992]}]}]};
      const {id}=await save(takeDoc);
      const source=async(track,from,to)=>{
        const response=await get(`/api/library/${id}/source?track=${track}&from=${from}&to=${to}`);
        assert.equal(response.status,200,await response.clone().text());
        return {response,pcm:Buffer.from(await response.arrayBuffer())};
      };
      // Program 795–894 ms -> source frames 19200..24025 (half-open), 4825 frames.
      const clip=await source('dialogue',795,894);
      assert.equal(clip.response.headers.get('content-type'),metadata.asset);
      const pcm=decodeWave(clip.pcm.toString('base64'));
      assert.equal(pcm.rate,48000); assert.equal(pcm.channels,1); assert.equal(pcm.frames,4825);
      assert.equal(clip.response.headers.get('x-source-first-frame'),'19200');
      const whole=decodeWave(take);
      assert.equal(pcm.sample(0,0),whole.sample(19200,0));
      assert.equal(pcm.sample(4824,0),whole.sample(24024,0));
      // Recovery reads the frozen record, so a changed draft is irrelevant.
      const broken={...takeDoc,tracks:[{...takeDoc.tracks[0],sync:[{source:200,program:[598,600]},{source:400,program:[800,802]},{source:600,program:[990,992]}]}]};
      await read(await send('/api/preview',broken),422);
      assert.equal((await source('dialogue',795,894)).pcm.length,clip.pcm.length);
      // Out-of-range or empty selections report instead of returning audio.
      await read(await get(`/api/library/${id}/source?track=dialogue&from=100&to=200`),422);
      await read(await get(`/api/library/${id}/source?track=dialogue&from=795&to=795`),422);
      await read(await get(`/api/library/${id}/source?track=unknown&from=795&to=894`),422);
    },
    ...checks({document, preview, rejected}),
  };
  const name=process.argv[2]??'proof';
  assert.ok(Object.hasOwn(actions,name),`Unknown workflow: ${name}`);
  await actions[name](); console.log(`Workflow ${name}: OK`);
} finally {
  await close(); await rm(storage,{force:true,recursive:true});
}
