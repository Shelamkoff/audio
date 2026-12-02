import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadAudioWaveform } from '../src/index.js';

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
  const body=new ReadableStream({start(c){controller=c;},pull(){started();return new Promise(()=>{});},cancel(){canceled++;}});
  environment(t,async()=>new Response(body),()=>assert.fail('aborted input must not decode'));
  const abort=new AbortController();
  const pending=loadAudioWaveform('https://example.test/a.wav',{signal:abort.signal});
  await reading;abort.abort();
  // Ensure the baseline fails instead of hanging forever.
  const result=await Promise.race([pending.then(()=> 'resolved',error=>error.name),new Promise(resolve=>setTimeout(()=>resolve('timeout'),100))]);
  if(result==='timeout'){controller.close();await pending.catch(()=>{});}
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
    assert.equal(bytes.byteLength,expected.length);assert.deepEqual(new Uint8Array(bytes),expected);
  });
  assert.deepEqual(await loadAudioWaveform('https://example.test/a.wav',{maxBytes:expected.length}),[.5]);
  assert.equal(body.locked,false);
});

test('stream byte limit is enforced before decoding even after capacity growth',async t=>{
  let canceled=0,count=0;
  const body=new ReadableStream({pull(c){count++;c.enqueue(new Uint8Array(4096));},cancel(){canceled++;}});
  environment(t,async()=>new Response(body),()=>assert.fail('oversized input must not decode'));
  await assert.rejects(loadAudioWaveform('https://example.test/a.wav',{maxBytes:10000}),RangeError);
  assert.equal(canceled,1);assert.equal(body.locked,false);assert.ok(count<=4);
});
