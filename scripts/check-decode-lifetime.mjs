// Real loader with externally rooted, noncooperative native decode promises.
// GC is engine-specific; the assertion concerns our retained JS references,
// not native memory that a decoder may still need while processing audio.
import assert from 'node:assert/strict';
import { loadAudioWaveform } from '../src/index.js';

assert.equal(typeof global.gc,'function','Run with node --expose-gc');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const jobs=[];
const refs=[];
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
async function createCases(){
  for(let i=0;i<100;i++){
    const controller=new AbortController();
    const payload={data:new Uint8Array(1024)};
    controller.signal.addEventListener('host-event',()=>payload.data);
    const request=loadAudioWaveform(new Blob(['encoded']),{signal:controller.signal});
    while(jobs.length<=i)await tick();
    const rejected=assert.rejects(request,{name:'AbortError'});
    controller.abort();await rejected;
    refs.push({signal:new WeakRef(controller.signal),payload:new WeakRef(payload)});
  }
}
try {
  await createCases();
  for(let i=0;i<12;i++){await tick();global.gc();}
  await tick();
  const signals=refs.filter(ref=>ref.signal.deref()).length;
  const payloads=refs.filter(ref=>ref.payload.deref()).length;
  assert.deepEqual({signals,payloads},{signals:0,payloads:0},'Retained aborted decoder signals: '+signals+'/100; host payloads: '+payloads+'/100');
  // Consume either outcome after cancellation; no late PCM inspection.
  for(let i=0;i<jobs.length;i++){
    if(i%2===0)jobs[i].resolve({get duration(){inspected++;throw Error('obsolete audio');}});
    else jobs[i].reject(Error('obsolete decode failure'));
  }
  await tick();
  assert.equal(inspected,0);
  console.log('PASS: 100 aborted waveform signals and host payloads collectible with 100 pending native decode promises');
} finally {
  if(previous===undefined)delete globalThis.OfflineAudioContext;
  else globalThis.OfflineAudioContext=previous;
}
