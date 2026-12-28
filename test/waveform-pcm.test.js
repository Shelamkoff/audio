import { settleFixture } from '../scripts/media-fixture.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {loadAudioWaveform} from '../src/index.js';

function chunk(tag,data){
  const bytes=new Uint8Array(8+data.length+(data.length%2));
  bytes.set(new TextEncoder().encode(tag));
  new DataView(bytes.buffer).setUint32(4,data.length,true);
  bytes.set(data,8);return bytes;
}
function riff(...chunks){
  const bytes=new Uint8Array(12+chunks.reduce((n,x)=>n+x.length,0));
  bytes.set(new TextEncoder().encode('RIFF'));
  new DataView(bytes.buffer).setUint32(4,bytes.length-8,true);
  bytes.set(new TextEncoder().encode('WAVE'),8);
  let offset=12;for(const c of chunks){bytes.set(c,offset);offset+=c.length;}
  return bytes;
}
function format({code=1,bits=16,channels=1,rate=8000,extended=false}={}){
  const bytes=new Uint8Array(extended?18:16),v=new DataView(bytes.buffer);
  v.setUint16(0,code,true);v.setUint16(2,channels,true);v.setUint32(4,rate,true);
  v.setUint32(8,rate*channels*bits/8,true);v.setUint16(12,channels*bits/8,true);v.setUint16(14,bits,true);
  return bytes;
}
function samples(bits,values,code=1){
  const bytes=new Uint8Array(values.length*bits/8),v=new DataView(bytes.buffer);
  for(let i=0;i<values.length;i++){
    const x=values[i],o=i*bits/8;
    if(code===3)v.setFloat32(o,x,true);
    else if(bits===8)v.setUint8(o,x);
    else if(bits===16)v.setInt16(o,x,true);
    else if(bits===24){v.setUint8(o,x&255);v.setUint8(o+1,(x>>8)&255);v.setUint8(o+2,(x>>16)&255);}
    else v.setInt32(o,x,true);
  }
  return bytes;
}
const pcm=(bytes,options={})=>settleFixture(loadAudioWaveform(new Blob([bytes]),{mode:'pcm-wav',timeoutMs:null,...options}));

test('direct bounded PCM mode supports integer widths, float clipping, channels, padding and bins',async t=>{
  const previous=globalThis.OfflineAudioContext;
  globalThis.OfflineAudioContext=class{constructor(){assert.fail('strict mode must not instantiate a native decoder');}};
  t.after(()=>{if(previous===undefined)delete globalThis.OfflineAudioContext;else globalThis.OfflineAudioContext=previous;});
  for(const [bits,raw] of [[8,[128,192,0,160,64,128]],[16,[0,16384,-32768,8192,-16384,0]],[24,[0,4194304,-8388608,2097152,-4194304,0]],[32,[0,1073741824,-2147483648,536870912,-1073741824,0]]]){
    const fmt=chunk('fmt ',format({bits,channels:2,extended:bits===24}));
    const bytes=riff(chunk('JUNK',Uint8Array.of(42)),fmt,chunk('data',samples(bits,raw)));
    const result=await pcm(bytes,{bins:3,maxSamples:6,maxDuration:3/8000});
    assert.deepEqual(result,[.5,1,.5]);assert.ok(Object.isFrozen(result));
    assert.deepEqual(await pcm(bytes,{bins:1}),[1]);
    assert.deepEqual(await pcm(bytes,{bins:2}),[.5,1]);
  }
  const floats=riff(chunk('fmt ',format({code:3,bits:32})),chunk('data',samples(32,[0,-.25,2],3)));
  assert.deepEqual(await pcm(floats,{bins:99}),[0,.25,1]);
  const odd=riff(chunk('fmt ',format({bits:8})),chunk('data',Uint8Array.of(128,0,192)));
  assert.deepEqual(await pcm(odd,{bins:3}),[0,1,.5]);
  // This path is usable even where Web Audio is unavailable.
  delete globalThis.OfflineAudioContext;
  assert.deepEqual(await pcm(odd,{bins:1}),[1]);
});

test('strict PCM mode rejects malformed layout, compressed data, nonfinite floats and oversized PCM before decoding',async()=>{
  const fmt=chunk('fmt ',format()),data=chunk('data',samples(16,[0,16384,-32768]));
  const good=riff(fmt,data);
  const changed=(offset,value,width=1)=>{const copy=good.slice(),v=new DataView(copy.buffer);
    if(width===1)v.setUint8(offset,value);else if(width===2)v.setUint16(offset,value,true);else v.setUint32(offset,value,true);
    return copy;};
  for(const bytes of [
    Uint8Array.of(1),changed(0,0),changed(8,0),changed(4,0,4),
    changed(16,0xffffffff,4),
    riff(fmt,fmt,data),riff(fmt,data,data),riff(data),riff(fmt),riff(fmt,chunk('data',new Uint8Array(0))),
    riff(chunk('fmt ',new Uint8Array(15)),data),
    riff(chunk('fmt ',format({code:6})),data),
    riff(chunk('fmt ',format({bits:12})),data),
    riff(chunk('fmt ',format({code:3,bits:16})),data),
    riff(chunk('fmt ',format({channels:0})),data),
    riff(chunk('fmt ',format({rate:0})),data),
    changed(32,99,2),changed(28,999,4),
    riff(fmt,chunk('data',Uint8Array.of(1))),
    riff(fmt,chunk('data',Uint8Array.of(1,2,3))),
    riff(chunk('fmt ',format({code:3,bits:32})),chunk('data',samples(32,[NaN],3))),
    riff(chunk('fmt ',format({code:3,bits:32})),chunk('data',samples(32,[Infinity],3))),
    riff(fmt,...Array.from({length:4095},()=>chunk('JUNK',new Uint8Array(0))),data),
    (()=>{const bytes=riff(fmt,chunk('data',Uint8Array.of(1,2,3)));const copy=bytes.slice(0,-1);
      new DataView(copy.buffer).setUint32(4,copy.length-8,true);return copy;})(),
    (()=>{const copy=new Uint8Array(good.length+1);copy.set(good);new DataView(copy.buffer).setUint32(4,copy.length-8,true);return copy;})(),
    (()=>{const extension=format({extended:true});extension[16]=1;return riff(chunk('fmt ',extension),data);})()
  ])await assert.rejects(pcm(bytes),{name:'EncodingError'});
  await assert.rejects(pcm(good,{maxSamples:2}),RangeError);
  await assert.rejects(pcm(good,{maxDuration:2/8000}),RangeError);
  await assert.rejects(pcm(good,{maxBytes:good.length-1}),RangeError);
  await assert.rejects(pcm(good,{mode:'unsupported'}),TypeError);
  assert.deepEqual(await pcm(good,{maxSamples:3,maxDuration:3/8000,bins:3}),[0,.5,1]);
});

test('large direct PCM scan yields to a task, observes cancellation and releases admission',async()=>{
  const bytes=riff(chunk('fmt ',format({bits:8,rate:48000})),chunk('data',new Uint8Array(600_000).fill(192)));
  const controller=new AbortController(),reason=Error('cancel PCM scan');
  const previousTimeout=globalThis.setTimeout,previousClear=globalThis.clearTimeout;
  let yielded=false,deadline;
  try{
    globalThis.setTimeout=(callback,delay)=>{
      if(delay===0){yielded=true;controller.abort(reason);return previousTimeout(callback,0);}
      deadline=previousTimeout(callback,delay);return deadline;
    };
    await assert.rejects(pcm(bytes,{signal:controller.signal,bins:1}),error=>error===reason);
    assert.ok(yielded);
  }finally{previousClear(deadline);globalThis.setTimeout=previousTimeout;globalThis.clearTimeout=previousClear;}
  assert.deepEqual(await pcm(bytes,{bins:1}),[.5]);
});

function omitSignalProperty(t, key) {
  const descriptor = Object.getOwnPropertyDescriptor(AbortSignal.prototype, key);
  if (!descriptor) return;
  t.after(() => Object.defineProperty(AbortSignal.prototype, key, descriptor));
  delete AbortSignal.prototype[key];
}

test('PCM loading and cancellation work on AbortSignal without throwIfAborted', async t => {
  omitSignalProperty(t, 'throwIfAborted');
  const bytes = riff(chunk('fmt ', format()), chunk('data', samples(16, [16384])));
  const controller = new AbortController();
  const reason = new Error('cancelled analysis');
  const load = () => settleFixture(loadAudioWaveform(new Blob([bytes]), {
    mode:'pcm-wav', signal:controller.signal, timeoutMs:1000,
  }));
  assert.deepEqual(await load(), [.5]);
  controller.abort(reason);
  await assert.rejects(load(), error => error === reason);
});

test('older signals without a reason reject pending reads with AbortError', async t => {
  omitSignalProperty(t, 'reason');
  omitSignalProperty(t, 'throwIfAborted');
  const bytes = riff(chunk('fmt ', format()), chunk('data', samples(16, [16384])));
  const controller = new AbortController();
  const pending = loadAudioWaveform(new Blob([bytes]), {
    mode:'pcm-wav', signal:controller.signal, timeoutMs:null,
  });
  controller.abort();
  await assert.rejects(pending, {name:'AbortError'});
});

test('the analysis deadline preserves TimeoutError even without AbortSignal.reason', async t => {
  omitSignalProperty(t, 'reason');
  omitSignalProperty(t, 'throwIfAborted');
  t.mock.method(globalThis, 'fetch', () => new Promise(() => {}));
  await assert.rejects(settleFixture(loadAudioWaveform('https://example.test/clip.wav', {
    mode:'pcm-wav', timeoutMs:5,
  })), {name:'TimeoutError'});
});
