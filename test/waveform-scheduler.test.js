import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadAudioWaveform } from '../src/index.js';

// These tests isolate the original admission, stream and cancellation
// machinery. Deadline behavior has separate deterministic timer tests.
function loadWithoutDeadline(source,options={}){
  if(!options||typeof options!=='object'||Array.isArray(options))return loadAudioWaveform(source,options);
  return loadAudioWaveform(source,{timeoutMs:null,...options});
}

const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function until(predicate,message){
  for(let i=0;i<100&&!predicate();i++)await tick();
  assert.ok(predicate(),message);
}
const pcm=()=>({duration:1,length:1,numberOfChannels:1,getChannelData:()=>Float32Array.of(.5)});

function fixture(t){
  const previousFetch=globalThis.fetch,previousDecoder=globalThis.OfflineAudioContext;
  const fetched=[],native=[],requests=[];
  let active=0,maximum=0;
  let fetchOverride=null,decodeOverride=null;
  globalThis.fetch=async url=>{
    const id=new URL(url).pathname.slice(1);fetched.push(id);
    return fetchOverride?fetchOverride(id):new Response(new TextEncoder().encode(id));
  };
  globalThis.OfflineAudioContext=class{
    decodeAudioData(bytes){
      const id=new TextDecoder().decode(bytes);
      if(decodeOverride){const result=decodeOverride(id);if(result!==undefined)return result;}
      active++;maximum=Math.max(maximum,active);
      let resolve,reject;
      const promise=new Promise((ok,fail)=>{resolve=ok;reject=fail;});
      const job={id,promise,done:false,settle(fail=false){
        if(job.done)return;job.done=true;active--;
        if(fail)reject(Error('native failure '+id));else resolve(pcm());
      }};
      native.push(job);return promise;
    }
  };
  function request(id,blockAbort=false,source='https://example.test/'+id){
    const controller=new AbortController();
    if(blockAbort)controller.signal.addEventListener('abort',event=>event.stopImmediatePropagation());
    const entry={id,controller,outcome:null};
    const observed=loadWithoutDeadline(source,{signal:controller.signal})
      .then(value=>{entry.outcome={value};},error=>{entry.outcome={error};});
    entry.observed=observed;requests.push(entry);return entry;
  }
  t.after(async()=>{
    for(const entry of requests)entry.controller.abort();
    for(let i=0;i<4;i++){for(const job of native)job.settle();await tick();}
    globalThis.fetch=previousFetch;
    if(previousDecoder===undefined)delete globalThis.OfflineAudioContext;
    else globalThis.OfflineAudioContext=previousDecoder;
  });
  return {fetched,native,request,get maximum(){return maximum;},
    overrideFetch(fn){fetchOverride=fn;},overrideDecode(fn){decodeOverride=fn;}};
}

test('scheduler bounds native decoding across requests, preserves FIFO, and removes canceled waiters',async t=>{
  const originalAny=AbortSignal.any;AbortSignal.any=undefined;
  t.after(()=>{AbortSignal.any=originalAny;});
  const f=fixture(t);
  const a=f.request('a'),b=f.request('b');
  await until(()=>f.native.length>=2,'two active native decoders');
  const c=f.request('c'),d=f.request('d'),e=f.request('e');
  await tick();
  assert.deepEqual(f.fetched,['a','b'],'queued jobs must not allocate encoded buffers');
  assert.equal(f.native.length,2);
  // A synthetic event cannot cancel the queued job or remove its listener.
  c.controller.signal.dispatchEvent(new Event('abort'));await tick();
  assert.equal(c.outcome,null);
  const why=Error('superseded');
  a.controller.abort(why);c.controller.abort(why);await tick();
  assert.equal(a.outcome?.error,why);
  assert.equal(c.outcome?.error,why);
  assert.deepEqual(f.fetched,['a','b'],'public cancellation must not release the active decoder slot');
  f.native[1].settle();
  await until(()=>f.native.length>=3,'first surviving waiter starts');
  assert.deepEqual(f.fetched,['a','b','d']);
  assert.deepEqual(b.outcome,{value:[.5]});
  f.native[0].settle(true); // late native rejection releases exactly one slot
  await until(()=>f.native.length>=4,'second surviving waiter starts');
  assert.deepEqual(f.fetched,['a','b','d','e']);
  assert.equal(a.outcome?.error,why);
  f.native[2].settle();f.native[3].settle();
  await Promise.all([a,b,c,d,e].map(x=>x.observed));
  assert.deepEqual(d.outcome,{value:[.5]});assert.deepEqual(e.outcome,{value:[.5]});
  assert.equal(f.maximum,2);
  const next=f.request('next');
  await until(()=>f.native.length>=5,'slots are reusable after both outcomes');
  f.native[4].settle();await next.observed;
  assert.deepEqual(next.outcome,{value:[.5]});
});

test('queued analysis admission is bounded and cancellation immediately frees a waiting position',async t=>{
  const f=fixture(t);
  const a=f.request('active-a'),b=f.request('active-b');
  await until(()=>f.native.length>=2,'two active native decoders');
  const waiting=Array.from({length:64},(_,i)=>f.request('queued-'+i));
  const overflow=f.request('overflow');
  await tick();
  assert.equal(overflow.outcome?.error?.name,'QuotaExceededError');
  assert.equal(f.fetched.length,2);
  waiting[0].controller.abort();await tick();
  assert.equal(waiting[0].outcome?.error?.name,'AbortError');
  const replacement=f.request('replacement');await tick();
  assert.equal(replacement.outcome,null,'cancellation must release queue capacity');
  // No canceled waiter can later start, even when both active jobs settle.
  for(const entry of [...waiting,replacement])entry.controller.abort();
  f.native[0].settle();f.native[1].settle(true);
  await Promise.all([a,b,...waiting,replacement].map(x=>x.observed));
  assert.deepEqual(f.fetched,['active-a','active-b']);
  assert.equal(b.outcome?.error?.message,'native failure active-b');
  const next=f.request('after-drain');
  await until(()=>f.native.length>=3,'queue was fully drained');
  f.native[2].settle();await next.observed;
  assert.deepEqual(next.outcome,{value:[.5]});
});

test('failure and abort before native decode release their analysis slots',async t=>{
  const f=fixture(t);
  let finishFetch;
  const stalled=new Promise(resolve=>{finishFetch=resolve;});
  let responseCanceled=0;
  f.overrideFetch(id=>{
    if(id==='stalled')return stalled;
    if(id==='fetch-failure')throw Error('fetch failure');
    return new Response(new TextEncoder().encode(id));
  });
  f.overrideDecode(id=>{if(id==='decode-throw')throw Error('synchronous decode failure');});
  const a=f.request('stalled'),b=f.request('active');
  await until(()=>f.native.length>=1&&f.fetched.length>=2,'one active fetch and one decoder');
  const failedFetch=f.request('fetch-failure'),failedDecode=f.request('decode-throw'),next=f.request('next');
  try{
    await tick();assert.deepEqual(f.fetched,['stalled','active']);
    a.controller.abort();
    await until(()=>f.native.length>=2,'pre-decode cancellation and failures free slots');
    assert.deepEqual(f.fetched,['stalled','active','fetch-failure','decode-throw','next']);
    assert.equal(a.outcome?.error?.name,'AbortError');
    assert.equal(failedFetch.outcome?.error?.message,'fetch failure');
    assert.equal(failedDecode.outcome?.error?.message,'synchronous decode failure');
    assert.equal(f.native[1].id,'next');
    f.native[0].settle();f.native[1].settle();
    await Promise.all([a,b,failedFetch,failedDecode,next].map(x=>x.observed));
    assert.deepEqual(next.outcome,{value:[.5]});
  }finally{
    finishFetch(new Response(new ReadableStream({cancel(){responseCanceled++;}})));
    await tick();
  }
  assert.equal(responseCanceled,1,'late canceled fetch body must be released');
});

test('a queued request aborted immediately after being granted never reads its source',async t=>{
  const originalAny=AbortSignal.any;AbortSignal.any=undefined;
  t.after(()=>{AbortSignal.any=originalAny;});
  const f=fixture(t);
  const a=f.request('a'),b=f.request('b');
  await until(()=>f.native.length>=2,'two active native decoders');
  const c=f.request('c'),d=f.request('d');
  // Admission removes the waiting listener just before resolving the queued
  // promise. Schedule abort at that exact boundary, independent of how many
  // microtasks decode and cooperative peak scanning take.
  const signal=c.controller.signal,remove=signal.removeEventListener.bind(signal);
  let granted=false;
  signal.removeEventListener=(type,listener,options)=>{
    remove(type,listener,options);
    if(type==='abort'&&!granted){granted=true;queueMicrotask(()=>c.controller.abort());}
  };
  f.native[0].settle();
  await until(()=>f.native.length>=3,'the next viable request takes the released slot');
  assert.ok(granted,'admission boundary observed');
  assert.equal(c.outcome?.error?.name,'AbortError');
  assert.deepEqual(f.fetched,['a','b','d']);
  f.native[1].settle();f.native[2].settle();
  await Promise.all([a,b,c,d].map(x=>x.observed));
  assert.deepEqual(d.outcome,{value:[.5]});
});

for(const outcome of ['admit','cancel','cleanup failure']){
  test('scheduler reserves FIFO admission before a reentrant signal cleanup: '+outcome,async t=>{
    const originalAny=AbortSignal.any;AbortSignal.any=undefined;
    t.after(()=>{AbortSignal.any=originalAny;});
    const f=fixture(t);
    const request=id=>f.request(id,false,new Blob([id]));
    const a=request('a'),b=request('b');
    await until(()=>f.native.length===2,'two native analyses');
    const c=request('c');
    const why=Error('canceled during grant'),failure=Error('listener cleanup failed');
    let d,triggered=false,cleanups=0;
    const signal=c.controller.signal,remove=signal.removeEventListener.bind(signal);
    signal.removeEventListener=(type,listener,options)=>{
      if(type==='abort')cleanups++;
      if(type==='abort'&&!triggered){
        triggered=true;
        // Submit a new analysis synchronously while a waiting analysis is
        // being granted. It must not bypass that grant's reserved slot.
        d=request('d');
        if(outcome==='cancel')c.controller.abort(why);
        remove(type,listener,options);
        if(outcome==='cleanup failure')throw failure;
        return;
      }
      remove(type,listener,options);
    };
    await tick();
    assert.deepEqual(f.native.map(job=>job.id),['a','b']);
    f.native[0].settle();
    await until(()=>f.native.length>=3,'a surviving request was admitted');
    for(let i=0;i<4;i++)await tick();
    assert.equal(triggered,true);
    assert.deepEqual(f.native.map(job=>job.id),['a','b',outcome==='admit'?'c':'d']);
    assert.equal(f.maximum,2);
    assert.deepEqual(a.outcome,{value:[.5]});
    if(outcome==='admit'){
      f.native[1].settle();
      await until(()=>f.native.length===4,'new waiter follows the previously queued analysis');
      assert.deepEqual(f.native.map(job=>job.id),['a','b','c','d']);
      f.native[2].settle();f.native[3].settle();
    }else{
      await until(()=>c.outcome!==null,'the canceled or failed grant settled');
      assert.deepEqual(c.outcome,{error:outcome==='cancel'?why:failure});
      assert.equal(cleanups,1,'a reentrant cancellation must not repeat grant cleanup');
      f.native[1].settle();f.native[2].settle();
    }
    await Promise.all([a,b,c,d].map(entry=>entry.observed));
    assert.deepEqual(b.outcome,{value:[.5]});
    assert.deepEqual(d.outcome,{value:[.5]});
    if(outcome==='admit')assert.deepEqual(c.outcome,{value:[.5]});
    const next=request('next');
    await until(()=>f.native.at(-1)?.id==='next','slots reusable after the reentrant grant');
    f.native.at(-1).settle();await next.observed;
    assert.deepEqual(next.outcome,{value:[.5]});
    assert.equal(f.maximum,2);
  });
}

test('native dependent signals promptly remove blocked-abort waiters without releasing active decoders',async t=>{
  const f=fixture(t);
  const a=f.request('a',true),b=f.request('b',true);
  await until(()=>f.native.length>=2,'two active decoders');
  const c=f.request('c',true),d=f.request('d');
  await tick();
  assert.deepEqual(f.fetched,['a','b']);
  const reason=Error('host stopped abort delivery');
  c.controller.signal.dispatchEvent(new Event('abort'));await tick();
  assert.equal(c.outcome,null);
  c.controller.abort(reason);a.controller.abort(reason);
  await tick();
  assert.equal(c.outcome?.error,reason);
  assert.equal(a.outcome?.error,reason);
  assert.deepEqual(f.fetched,['a','b']);
  f.native[0].settle(true);
  await until(()=>f.native.length>=3,'surviving waiter starts after native settlement');
  assert.deepEqual(f.fetched,['a','b','d']);
  f.native[1].settle();f.native[2].settle();
  await Promise.all([a,b,c,d].map(x=>x.observed));
  assert.deepEqual(d.outcome,{value:[.5]});
  assert.equal(f.maximum,2);
});

test('canceled native Blob reads keep admission until settlement and successful reads transfer it to decode',async t=>{
  const f=fixture(t);
  const previousRead=Blob.prototype.arrayBuffer;
  const reads=[],requests=[];
  function blobRequest(id){
    const entry=f.request(id,false,new Blob([id]));requests.push(entry);return entry;
  }
  function urlRequest(id){const entry=f.request(id);requests.push(entry);return entry;}
  const bytes=id=>new TextEncoder().encode(id).buffer;
  Blob.prototype.arrayBuffer=function(){
    let resolve,reject;
    const promise=new Promise((ok,fail)=>{resolve=ok;reject=fail;});
    reads.push({resolve,reject});return promise;
  };
  try{
    const a=blobRequest('a'),b=blobRequest('b');
    await until(()=>reads.length>=2,'two active Blob reads');
    const c=blobRequest('c'),d=urlRequest('d');
    await tick();assert.equal(reads.length,2);assert.deepEqual(f.fetched,[]);
    const reason=Error('cancel native Blob read');
    a.controller.abort(reason);b.controller.abort(reason);await tick();
    assert.equal(a.outcome?.error,reason);assert.equal(b.outcome?.error,reason);
    assert.equal(reads.length,2,'public cancellation must not start another native Blob read');
    assert.deepEqual(f.fetched,[],'canceled native reads still occupy both slots');
    reads[0].resolve(bytes('obsolete-a'));
    await until(()=>reads.length>=3,'native read fulfillment releases one slot');
    assert.equal(f.native.length,0,'obsolete bytes must not reach decode');
    assert.deepEqual(f.fetched,[]);
    reads[1].reject(Error('obsolete read failure'));
    await until(()=>f.native.length>=1,'native read rejection releases the other slot');
    assert.deepEqual(f.fetched,['d']);assert.equal(f.native[0].id,'d');
    const e=urlRequest('e');
    reads[2].resolve(bytes('c'));
    await until(()=>f.native.length>=2,'successful Blob read proceeds to native decode');
    assert.equal(f.native[1].id,'c');
    assert.deepEqual(f.fetched,['d'],'read-to-decode handoff must not grant an extra slot');
    f.native[0].settle();
    await until(()=>f.native.length>=3,'next waiter starts after actual native decode settlement');
    assert.deepEqual(f.fetched,['d','e']);assert.equal(f.native[2].id,'e');
    f.native[1].settle();f.native[2].settle();
    await Promise.all(requests.map(entry=>entry.observed));
    assert.deepEqual(c.outcome,{value:[.5]});assert.deepEqual(d.outcome,{value:[.5]});assert.deepEqual(e.outcome,{value:[.5]});
    assert.equal(f.maximum,2);
  }finally{
    for(const entry of requests)entry.controller.abort();
    for(const read of reads)read.resolve(bytes('cleanup'));
    Blob.prototype.arrayBuffer=previousRead;
    await tick();
  }
});

test('synchronous and asynchronous Blob read failures release admission without starting a decoder',async t=>{
  const f=fixture(t),previousRead=Blob.prototype.arrayBuffer;
  let count=0;
  try{
    Blob.prototype.arrayBuffer=function(){
      if(count++===0)throw Error('synchronous Blob failure');
      return Promise.reject(Error('asynchronous Blob failure'));
    };
    const a=f.request('a',false,new Blob(['a'])),b=f.request('b',false,new Blob(['b']));
    const c=f.request('c'),d=f.request('d');
    await until(()=>f.native.length>=2,'both failed reads release their slots');
    assert.equal(a.outcome?.error?.message,'synchronous Blob failure');
    assert.equal(b.outcome?.error?.message,'asynchronous Blob failure');
    assert.deepEqual(f.native.map(job=>job.id),['c','d']);
    f.native[0].settle();f.native[1].settle();
    await Promise.all([a,b,c,d].map(entry=>entry.observed));
    assert.deepEqual(c.outcome,{value:[.5]});assert.deepEqual(d.outcome,{value:[.5]});
  }finally{Blob.prototype.arrayBuffer=previousRead;}
});
