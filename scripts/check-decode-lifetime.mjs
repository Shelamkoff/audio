// Real loader with externally rooted, noncooperative native promises.
// GC is engine-specific; the assertion concerns our retained JS references,
// not native memory that a decoder or Blob reader may need while running.
import assert from 'node:assert/strict';
import { loadAudioWaveform } from '../src/index.js';

assert.equal(typeof global.gc,'function','Run with node --expose-gc');
const tick=()=>new Promise(resolve=>setImmediate(resolve));

async function verify(stage){
  const jobs=[];
  let retainedSignals=0,retainedPayloads=0,inspected=0;
  const previous=globalThis.OfflineAudioContext;
  const previousRead=Blob.prototype.arrayBuffer;
  function pending(){
    let resolve,reject;
    const promise=new Promise((ok,fail)=>{resolve=ok;reject=fail;});
    jobs.push({promise,resolve,reject});
    return promise;
  }
  globalThis.OfflineAudioContext=class {
    decodeAudioData(){
      if(stage==='decoder')return pending();
      inspected++;throw Error('obsolete Blob read reached decode');
    }
  };
  if(stage==='Blob read')Blob.prototype.arrayBuffer=pending;
  async function createBatch(){
    const refs=[];
    for(let i=0;i<2;i++){
      const expected=jobs.length+1;
      const controller=new AbortController();
      const payload={data:new Uint8Array(1024)};
      controller.signal.addEventListener('host-event',()=>payload.data);
      const request=loadAudioWaveform(new Blob(['encoded']),{signal:controller.signal,timeoutMs:null});
      for(let attempt=0;attempt<100&&jobs.length<expected;attempt++)await tick();
      assert.equal(jobs.length,expected,'expected active native '+stage);
      const rejected=assert.rejects(request,{name:'AbortError'});
      controller.abort();await rejected;
      refs.push({signal:new WeakRef(controller.signal),payload:new WeakRef(payload)});
    }
    return refs;
  }
  try{
    // Keep each pair pending until reachability is checked. Native read
    // and decoder settlement then release their slots for the next pair.
    for(let batch=0;batch<50;batch++){
      const refs=await createBatch();
      for(let i=0;i<6;i++){await tick();global.gc();}
      await tick();
      retainedSignals+=refs.filter(ref=>ref.signal.deref()).length;
      retainedPayloads+=refs.filter(ref=>ref.payload.deref()).length;
      const first=jobs[batch*2],second=jobs[batch*2+1];
      first.resolve(stage==='decoder'?{get duration(){inspected++;throw Error('obsolete audio');}}:new ArrayBuffer(7));
      second.reject(Error('obsolete '+stage+' failure'));
      await tick();
    }
    assert.deepEqual({signals:retainedSignals,payloads:retainedPayloads},{signals:0,payloads:0},'Retained aborted '+stage+' signals: '+retainedSignals+'/100; host payloads: '+retainedPayloads+'/100');
    assert.equal(inspected,0);
    console.log('PASS: 100 aborted waveform signals and host payloads collectible in 50 batches of 2 pending native '+stage+' promises');
  }finally{
    Blob.prototype.arrayBuffer=previousRead;
    if(previous===undefined)delete globalThis.OfflineAudioContext;
    else globalThis.OfflineAudioContext=previous;
  }
}

await verify('decoder');
await verify('Blob read');
