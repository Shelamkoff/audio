import { settleFixture } from '../scripts/media-fixture.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadAudioWaveform } from '../src/index.js';

// These tests isolate the original admission, stream and cancellation
// machinery. Deadline behavior has separate deterministic timer tests.
function loadWithoutDeadline(source,options={}){
  if(!options||typeof options!=='object'||Array.isArray(options))return loadAudioWaveform(source,options);
  return settleFixture(loadAudioWaveform(source,{timeoutMs:null,...options}));
}

function environment(t,fetcher,decode) {
  const previousFetch=globalThis.fetch, previousDecoder=globalThis.OfflineAudioContext;
  t.after(()=>{
    globalThis.fetch=previousFetch;
    if(previousDecoder===undefined)delete globalThis.OfflineAudioContext;else globalThis.OfflineAudioContext=previousDecoder;
  });
  globalThis.fetch=fetcher;
  globalThis.OfflineAudioContext=class {
    async decodeAudioData(bytes){decode(bytes);return {duration:1,length:1,numberOfChannels:1,getChannelData:()=>Float32Array.of(.5)};}
  };
}

test('aborting a stalled response read cancels the stream and settles promptly',async t=>{
  let started,canceled=0,controller;
  const reading=new Promise(resolve=>{started=resolve;});
  // Disable speculative stream prefetch. pull() must correspond to an actual
  // pending reader.read(), not a request for headers or an unlocked body.
  const body=new ReadableStream({start(c){controller=c;},pull(){started();return new Promise(()=>{});},cancel(){canceled++;}},{highWaterMark:0});
  environment(t,async()=>new Response(body),()=>assert.fail('aborted input must not decode'));
  const abort=new AbortController();
  const pending=loadWithoutDeadline('https://example.test/a.wav',{signal:abort.signal});
  const observed=pending.then(()=> 'resolved',error=>error.name);
  await settleFixture(reading);
  assert.equal(body.locked,true,'the loader must own a pending read before abort');
  abort.abort();
  // Release the mutant's pending read even if cancellation was ineffective.
  let timer;
  const result=await Promise.race([observed,new Promise(resolve=>{timer=setTimeout(()=>resolve('timeout'),100);})]);
  clearTimeout(timer);
  if(result==='timeout'){controller.close();await observed;}
  assert.equal(result,'AbortError');assert.equal(canceled,1);assert.equal(body.locked,false);
});

test('copies every fragmented chunk into the exact-length decoder input',async t=>{
  const expected=Uint8Array.from({length:20001},(_,i)=>i%251);
  let offset=0;
  const body=new ReadableStream({pull(c){
    if(offset===expected.length){c.close();return;}
    const size=Math.min(expected.length-offset,offset%7+1);
    c.enqueue(expected.slice(offset,offset+size));offset+=size;
  }});
  environment(t,async()=>new Response(body),bytes=>{
    assert.equal(bytes.byteLength,expected.length);assert.equal(Buffer.compare(Buffer.from(bytes),Buffer.from(expected)),0);
  });
  assert.deepEqual(await loadWithoutDeadline('https://example.test/a.wav',{maxBytes:expected.length}),[.5]);
  assert.equal(body.locked,false);
});

test('copies the boundary chunk before yielding to a producer that reuses its buffer',async t=>{
  const boundary=Uint8Array.of(7);
  let count=0,timer,reused=false;
  t.after(()=>clearTimeout(timer));
  const body=new ReadableStream({pull(c){
    count++;
    if(count<512){c.enqueue(Uint8Array.of(1));return;}
    c.enqueue(boundary);
    // This task was queued before the loader schedules its fairness yield.
    timer=setTimeout(()=>{boundary[0]=255;reused=true;},0);
    c.close();
  }},{highWaterMark:0});
  environment(t,async()=>new Response(body),bytes=>{
    assert.equal(reused,true,'the producer task must run before decode');
    assert.equal(boundary[0],255);
    assert.deepEqual(new Uint8Array(bytes),Uint8Array.from({length:512},(_,i)=>i===511?7:1));
  });
  assert.deepEqual(await loadWithoutDeadline('https://example.test/a.wav'),[.5]);
  assert.equal(body.locked,false);
});

test('stream byte limit is enforced before decoding even after capacity growth',async t=>{
  let canceled=0,count=0;
  const body=new ReadableStream({pull(c){count++;c.enqueue(new Uint8Array(4096));},cancel(){canceled++;}});
  environment(t,async()=>new Response(body),()=>assert.fail('oversized input must not decode'));
  await assert.rejects(loadWithoutDeadline('https://example.test/a.wav',{maxBytes:10000}),RangeError);
  assert.equal(canceled,1);assert.equal(body.locked,false);assert.ok(count<=4);
});

test('partial responses and missing bodies reject before decoding and cancel unused streams', async t=>{
  let canceled=0;
  const body=new ReadableStream({start(c){c.enqueue(Uint8Array.of(1));c.close();},cancel(){canceled++;}});
  const responses=[new Response(body,{status:206}),new Response(null,{status:200})];
  environment(t,async()=>responses.shift(),()=>assert.fail('incomplete response must not decode'));
  for(let i=0;i<2;i++)await assert.rejects(loadWithoutDeadline('https://example.test/a.wav'),{name:'NetworkError'});
  assert.equal(canceled,1);assert.equal(body.locked,false);
});

test('declared oversize response is canceled before reading or decoding', async t=>{
  let canceled=0;
  const body=new ReadableStream({start(c){c.enqueue(Uint8Array.of(1));c.close();},cancel(){canceled++;}});
  environment(t,async()=>new Response(body,{headers:{'content-length':'10001'}}),()=>assert.fail('oversized response must not decode'));
  await assert.rejects(loadWithoutDeadline('https://example.test/a.wav',{maxBytes:10000}),RangeError);
  assert.equal(canceled,1);assert.equal(body.locked,false);
});

test('empty network chunks do not affect exact-length collection and empty files reject', async t=>{
  const body=new ReadableStream({start(c){c.enqueue(new Uint8Array());c.enqueue(Uint8Array.of(1,2,3));c.close();}});
  const empty=new ReadableStream({start(c){c.close();}});
  const responses=[new Response(body),new Response(empty)];let decoded=0;
  environment(t,async()=>responses.shift(),bytes=>{decoded++;assert.deepEqual(new Uint8Array(bytes),Uint8Array.of(1,2,3));});
  assert.deepEqual(await loadWithoutDeadline('https://example.test/a.wav'),[.5]);
  await assert.rejects(loadWithoutDeadline('https://example.test/a.wav'),TypeError);
  assert.equal(decoded,1);assert.equal(body.locked,false);assert.equal(empty.locked,false);
});

test('duration and aggregate channel sample limits independently prevent waveform analysis',async t=>{
  const previous=globalThis.OfflineAudioContext;
  t.after(()=>{if(previous===undefined)delete globalThis.OfflineAudioContext;else globalThis.OfflineAudioContext=previous;});
  let reads=0;
  const samples=Float32Array.of(.25,.25,.25,.25,.75,.75,.75,.75);
  globalThis.OfflineAudioContext=class {
    async decodeAudioData(){return {duration:2,length:samples.length,numberOfChannels:2,getChannelData:()=>{reads++;return samples;}};}
  };
  const blob=new Blob(['audio']);
  await assert.rejects(loadWithoutDeadline(blob,{maxDuration:1,maxSamples:100}),RangeError);
  await assert.rejects(loadWithoutDeadline(blob,{maxDuration:2,maxSamples:15}),RangeError);
  assert.equal(reads,0);
  await assert.doesNotReject(async()=>{
    assert.deepEqual(await loadWithoutDeadline(blob,{maxDuration:2,maxSamples:16,bins:2}),[.25,.75]);
  });
  assert.equal(reads,2);
});

test('aborting before fetch headers arrive settles promptly and discards the late body',async t=>{
  let respond,canceled=0,decoded=0;
  const native=new Promise(resolve=>{respond=resolve;});
  const body=new ReadableStream({cancel(){canceled++;}});
  const abort=new AbortController(),reason=new Error('superseded before headers');
  environment(t,(_,options)=>{
    assert.equal(options.signal,abort.signal);
    assert.equal(options.credentials,'same-origin');
    return native;
  },()=>decoded++);
  const pending=loadWithoutDeadline('https://example.test/a.wav',{signal:abort.signal,timeoutMs:null});
  const observed=pending.then(()=>({resolved:true}),error=>({error}));
  abort.abort(reason);
  let timer;
  const first=await Promise.race([observed,new Promise(resolve=>{timer=setTimeout(()=>resolve({timeout:true}),100);})]);
  clearTimeout(timer);
  // Release the fake fetch even if the implementation is defective.
  respond(new Response(body,{status:206}));
  await observed;await new Promise(resolve=>setImmediate(resolve));
  assert.equal(first.error,reason);
  assert.equal(canceled,1);
  assert.equal(body.locked,false);
  assert.equal(decoded,0);
});

test('abort between fetch fulfillment and response consumption wins over HTTP validation',async t=>{
  let respond,canceled=0;
  const native=new Promise(resolve=>{respond=resolve;});
  const body=new ReadableStream({cancel(){canceled++;}});
  const abort=new AbortController(),reason=new Error('superseded after headers');
  environment(t,()=>native,()=>assert.fail('aborted input must not decode'));
  const pending=loadWithoutDeadline('https://example.test/a.wav',{signal:abort.signal});
  const rejected=assert.rejects(pending,error=>error===reason);
  const response=new Response(body,{status:206,headers:{'content-length':'10001'}});
  let statusReads=0;
  Object.defineProperty(response,'status',{get(){statusReads++;return 206;}});
  respond(response);
  queueMicrotask(()=>abort.abort(reason));
  await rejected;
  assert.equal(statusReads,0,'a canceled response must be discarded before HTTP validation');
  assert.equal(canceled,1);
  assert.equal(body.locked,false);
});

test('late fetch rejection is consumed after cancellation',async t=>{
  let fail;
  const native=new Promise((_,reject)=>{fail=reject;});
  const abort=new AbortController(),reason=new Error('cancel fetch');
  environment(t,()=>native,()=>assert.fail('aborted input must not decode'));
  const pending=loadWithoutDeadline('https://example.test/a.wav',{signal:abort.signal});
  const observed=pending.then(()=>null,error=>error);
  abort.abort(reason);
  let timer;
  const first=await Promise.race([observed,new Promise(resolve=>{timer=setTimeout(()=>resolve('timeout'),100);})]);
  clearTimeout(timer);
  fail(new TypeError('obsolete fetch failure'));
  await observed;await new Promise(resolve=>setImmediate(resolve));
  assert.equal(first,reason);
});

test('a queued stream failure does not replace the caller abort reason',async t=>{
  let started,controller;
  const reading=new Promise(resolve=>{started=resolve;});
  const body=new ReadableStream({
    start(c){controller=c;},
    pull(){started();return new Promise(()=>{});}
  },{highWaterMark:0});
  environment(t,async()=>new Response(body),()=>assert.fail('aborted input must not decode'));
  const abort=new AbortController(),reason=new Error('caller canceled read');
  const pending=loadWithoutDeadline('https://example.test/a.wav',{signal:abort.signal});
  const rejected=assert.rejects(pending,error=>error===reason);
  await settleFixture(reading);
  assert.equal(body.locked,true);
  controller.error(new TypeError('native read failed'));
  abort.abort(reason);
  await rejected;
  assert.equal(body.locked,false);
});

test('a stream failure without cancellation is propagated unchanged and releases its lock',async t=>{
  let started,controller;
  const reading=new Promise(resolve=>{started=resolve;});
  const body=new ReadableStream({
    start(c){controller=c;},
    pull(){started();return new Promise(()=>{});}
  },{highWaterMark:0});
  environment(t,async()=>new Response(body),()=>assert.fail('failed input must not decode'));
  const abort=new AbortController(),reason=new TypeError('native stream failed');
  const pending=loadWithoutDeadline('https://example.test/a.wav',{signal:abort.signal});
  const rejected=assert.rejects(pending,error=>error===reason);
  await settleFixture(reading);
  assert.equal(body.locked,true);
  controller.error(reason);
  await rejected;
  assert.equal(abort.signal.aborted,false);
  assert.equal(body.locked,false);
});

test('canceling an in-flight read does not await a stalled stream cancel algorithm',async t=>{
  let started,finishCancel,controller,canceled=0;
  const reading=new Promise(resolve=>{started=resolve;});
  const cancellation=new Promise(resolve=>{finishCancel=resolve;});
  const body=new ReadableStream({
    start(c){controller=c;},
    pull(){started();return new Promise(()=>{});},
    cancel(){canceled++;return cancellation;}
  },{highWaterMark:0});
  environment(t,async()=>new Response(body),()=>assert.fail('aborted input must not decode'));
  const abort=new AbortController(),reason=new Error('cancel stalled stream');
  const pending=loadWithoutDeadline('https://example.test/a.wav',{signal:abort.signal});
  const observed=pending.then(()=>null,error=>error);
  await settleFixture(reading);
  abort.abort(reason);
  let timer;
  const result=await Promise.race([observed,new Promise(resolve=>{timer=setTimeout(()=>resolve('timeout'),100);})]);
  clearTimeout(timer);
  finishCancel();
  // If the loader never called cancel(), unblock the outstanding read.
  if(result==='timeout' && !canceled)controller.close();
  await observed;
  assert.equal(result,reason);
  assert.equal(canceled,1);
  assert.equal(body.locked,false);
});

test('synthetic abort cannot truncate a partially collected response or consume the real abort listener',async t=>{
  for(const legacy of [true,false])for(const cancel of [false,true])await t.test((legacy?'legacy':'dependent')+' '+(cancel?'real abort':'complete'),async t=>{
    const originalAny=AbortSignal.any;
    if(legacy)AbortSignal.any=undefined;
    t.after(()=>{AbortSignal.any=originalAny;});
    let controller,started,canceled=0,pulls=0,decoded=0;
    const reading=new Promise(resolve=>{started=resolve;});
    const body=new ReadableStream({
      start(c){controller=c;},
      pull(c){
        if(pulls++===0)c.enqueue(Uint8Array.of(1,2,3));
        else{started();return new Promise(()=>{});}
      },
      cancel(){canceled++;}
    },{highWaterMark:0});
    environment(t,async()=>new Response(body),bytes=>{
      decoded++;assert.deepEqual([...new Uint8Array(bytes)],[1,2,3,4,5]);
    });
    const abort=new AbortController(),reason=new Error('actual stream cancellation');
    if(!legacy)abort.signal.addEventListener('abort',event=>event.stopImmediatePropagation());
    let outcome;
    const observed=loadWithoutDeadline('https://example.test/a.wav',{signal:abort.signal})
      .then(value=>{outcome={value};},error=>{outcome={error};});
    try{
      await settleFixture(reading);
      abort.signal.dispatchEvent(new Event('abort'));
      await new Promise(resolve=>setImmediate(resolve));
      assert.equal(abort.signal.aborted,false);
      assert.equal(outcome,undefined);
      assert.equal(canceled,0);
      assert.equal(body.locked,true);
      if(cancel){
        abort.abort(reason);
        await new Promise(resolve=>setImmediate(resolve));
        assert.equal(outcome?.error,reason);
        assert.equal(canceled,1);
        assert.equal(decoded,0);
      }else{
        controller.enqueue(Uint8Array.of(4,5));controller.close();
        await observed;
        assert.deepEqual(outcome,{value:[.5]});
        assert.equal(decoded,1);assert.equal(canceled,0);
      }
      assert.equal(body.locked,false);
    }finally{
      abort.abort(reason);
      try{controller.close();}catch{}
      await observed;
    }
  });
});

test('fragmented streams yield to tasks before decoding, including empty chunks',async t=>{
  for(const size of [0,1])for(const cancel of [true,false])await t.test('size='+size+',cancel='+cancel,async t=>{
    const abort=new AbortController(),reason=Error('timer cancellation'),limit=2048;
    let pulls=0,cancels=0,decoded=0,timerRan=false,timer;
    const body=new ReadableStream({
      pull(controller){
        if(pulls++===0)timer=setTimeout(()=>{timerRan=true;if(cancel)abort.abort(reason);},0);
        if(pulls<=limit)controller.enqueue(size===0?new Uint8Array(0):Uint8Array.of(pulls%251));
        else{controller.enqueue(Uint8Array.of(42));controller.close();}
      },
      cancel(){cancels++;}
    },{highWaterMark:0});
    environment(t,async()=>new Response(body),bytes=>{
      decoded++;
      assert.equal(timerRan,true,'a task must run before native decode');
      const expected=Uint8Array.from({length:size*limit+1},(_,i)=>i===size*limit?42:(i+1)%251);
      assert.deepEqual(new Uint8Array(bytes),expected);
    });
    try{
      const outcome=await loadWithoutDeadline('https://example.test/fragmented.wav',{signal:abort.signal})
        .then(value=>({value}),error=>({error}));
      assert.equal(timerRan,true);
      if(cancel){
        assert.equal(outcome.error,reason);
        assert.equal(decoded,0);assert.equal(cancels,1);
        assert.ok(pulls<=512,'abort must run during the first bounded batch');
      }else{
        assert.deepEqual(outcome,{value:[.5]});
        assert.equal(decoded,1);assert.equal(cancels,0);assert.equal(pulls,limit+1);
      }
      assert.equal(body.locked,false);
    }finally{clearTimeout(timer);abort.abort(reason);}
  });
});

test('canceling a delayed stream task yield removes its timer and releases the reader',async t=>{
  const originalTimeout=globalThis.setTimeout,originalClear=globalThis.clearTimeout;
  const abort=new AbortController(),reason=Error('cancel delayed task yield');
  let pulls=0,cancels=0,timerId=0;
  const timers=new Map();
  const body=new ReadableStream({
    // Finite even under mutants that eliminate every task yield: those
    // must fail an assertion rather than starving the mutation runner.
    pull(controller){
      if(++pulls<=2048)controller.enqueue(new Uint8Array(0));
      else{controller.enqueue(Uint8Array.of(42));controller.close();}
    },
    cancel(){cancels++;}
  },{highWaterMark:0});
  const response=new Response(body);
  environment(t,async()=>response,()=>assert.fail('canceled yield must not decode'));
  try{
    // Model a throttled browser timer without depending on wall-clock time.
    globalThis.setTimeout=callback=>{timers.set(++timerId,callback);return timerId;};
    globalThis.clearTimeout=id=>{timers.delete(id);};
    const observed=loadWithoutDeadline('https://example.test/fragmented.wav',{signal:abort.signal,timeoutMs:null})
      .then(value=>({value}),error=>({error}));
    for(let i=0;i<100&&!timers.size;i++)await new Promise(resolve=>setImmediate(resolve));
    assert.equal(timers.size,1);
    assert.equal(pulls,512);
    abort.signal.dispatchEvent(new Event('abort'));
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(timers.size,1,'synthetic abort must not clear the active task');
    abort.abort(reason);
    const outcome=await observed;
    assert.equal(outcome.error,reason);
    assert.equal(cancels,1);
    assert.equal(body.locked,false);
    assert.equal(timers.size,0,'canceled analysis must not retain its task timer');
  }finally{
    abort.abort(reason);
    timers.clear();
    globalThis.setTimeout=originalTimeout;globalThis.clearTimeout=originalClear;
  }
});
