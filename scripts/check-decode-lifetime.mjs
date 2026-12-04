// Real loader with externally rooted, noncooperative native decode promises.
// GC is engine-specific; the assertion concerns our retained JS references,
// not native memory that a decoder may still need while processing audio.
import assert from 'node:assert/strict';
import { loadAudioWaveform } from '../src/index.js';

assert.equal(typeof global.gc,'function','Run with node --expose-gc');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const jobs=[];
let retainedSignals=0,retainedPayloads=0;
const previous=globalThis.OfflineAudioContext;
let inspected=0;
globalThis.OfflineAudioContext=class {
  decodeAudioData(){
    let resolve,reject;
    const promise=new Promise((ok,fail)=>{resolve=ok;reject=fail;});
    jobs.push({promise,resolve,reject});
    return promise;
  }
};
async function createBatch(){
  const refs=[];
  for(let i=0;i<2;i++){
    const expected=jobs.length+1;
    const controller=new AbortController();
    const payload={data:new Uint8Array(1024)};
    controller.signal.addEventListener('host-event',()=>payload.data);
    const request=loadAudioWaveform(new Blob(['encoded']),{signal:controller.signal});
    for(let attempt=0;attempt<100&&jobs.length<expected;attempt++)await tick();
    assert.equal(jobs.length,expected,'expected active native decoder');
    const rejected=assert.rejects(request,{name:'AbortError'});
    controller.abort();await rejected;
    refs.push({signal:new WeakRef(controller.signal),payload:new WeakRef(payload)});
  }
  return refs;
}
try {
  // With bounded admission, retain two pending native decodes at a time.
  // Inspect each pair before its native settlement, for 100 total cases.
  for(let batch=0;batch<50;batch++){
    const refs=await createBatch();
    for(let i=0;i<6;i++){await tick();global.gc();}
    await tick();
    retainedSignals+=refs.filter(ref=>ref.signal.deref()).length;
    retainedPayloads+=refs.filter(ref=>ref.payload.deref()).length;
    const first=jobs[batch*2],second=jobs[batch*2+1];
    first.resolve({get duration(){inspected++;throw Error('obsolete audio');}});
    second.reject(Error('obsolete decode failure'));
    await tick();
  }
  assert.deepEqual({signals:retainedSignals,payloads:retainedPayloads},{signals:0,payloads:0},'Retained aborted decoder signals: '+retainedSignals+'/100; host payloads: '+retainedPayloads+'/100');
  assert.equal(inspected,0);
  console.log('PASS: 100 aborted waveform signals and host payloads collectible in 50 batches of 2 pending native decode promises');
} finally {
  if(previous===undefined)delete globalThis.OfflineAudioContext;
  else globalThis.OfflineAudioContext=previous;
}
