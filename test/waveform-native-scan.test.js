import { settleFixture } from '../scripts/media-fixture.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {loadAudioWaveform,createWaveformPeaks} from '../src/index.js';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function until(predicate,message){
  for(let i=0;i<100&&!predicate();i++)await tick();
  assert.ok(predicate(),message);
}
function decoded(channels){
  return {duration:channels[0].length/16000,length:channels[0].length,numberOfChannels:channels.length,getChannelData:index=>channels[index]};
}
const large=()=>{
  const length=300_001,channels=[new Float32Array(length),new Float32Array(length)];
  let seed=9371;
  for(const channel of channels)for(let i=0;i<channel.length;i++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    channel[i]=(seed/4294967296-.5)*1.8;
  }
  channels[1][200_013]=-1.5;
  return channels;
};

test('cooperative decoded PCM scan agrees exactly with synchronous bins',async t=>{
  const previousDecoder=globalThis.OfflineAudioContext,previousTimeout=globalThis.setTimeout;
  t.after(()=>{globalThis.setTimeout=previousTimeout;if(previousDecoder===undefined)delete globalThis.OfflineAudioContext;else globalThis.OfflineAudioContext=previousDecoder;});
  const channels=large();let yields=0;
  globalThis.setTimeout=(callback,delay)=>{if(delay===0)yields++;return previousTimeout(callback,delay);};
  globalThis.OfflineAudioContext=class{async decodeAudioData(){return decoded(channels);}};
  for(const bins of [1,97,512]){
    const before=yields;
    const result=await settleFixture(loadAudioWaveform(new Blob(['encoded']),{bins,timeoutMs:null}));
    assert.deepEqual(result,createWaveformPeaks(channels,bins));
    assert.ok(Object.isFrozen(result));assert.equal(yields-before,2);
  }
  channels[0][299_999]=NaN;
  await assert.rejects(loadAudioWaveform(new Blob(['encoded']),{timeoutMs:null}),TypeError);
});

test('native decoding retains admission during cooperative scan and abort releases the scan slot',async()=>{
  const oldDecoder=globalThis.OfflineAudioContext,oldTimeout=globalThis.setTimeout,oldClear=globalThis.clearTimeout;
  const controller=new AbortController(),secondController=new AbortController(),thirdController=new AbortController(),reason=Error('cancel decoded scan');
  const timers=new Map();let id=0,decodes=0,settleSecond;
  const secondNative=new Promise(resolve=>{settleSecond=resolve;});
  const channels=large(),small=decoded([Float32Array.of(.25)]);
  const observe=request=>{const state={outcome:null};state.promise=request.then(value=>{state.outcome={value};},error=>{state.outcome={error};});return state;};
  try{
    globalThis.setTimeout=callback=>{timers.set(++id,callback);return id;};
    globalThis.clearTimeout=key=>timers.delete(key);
    globalThis.OfflineAudioContext=class{
      decodeAudioData(){decodes++;return decodes===1?Promise.resolve(decoded(channels)):decodes===2?secondNative:Promise.resolve(small);}
    };
    const blob=new Blob(['encoded']);
    const first=observe(loadAudioWaveform(blob,{signal:controller.signal,timeoutMs:null,bins:1}));
    const second=observe(loadAudioWaveform(blob,{signal:secondController.signal,timeoutMs:null}));
    const third=observe(loadAudioWaveform(blob,{signal:thirdController.signal,timeoutMs:null}));
    await until(()=>timers.size===1&&decodes>=2,'two admitted analyses, first scan yielded');
    assert.equal(decodes,2,'decoded scan must continue owning its slot');
    assert.equal(third.outcome,null);
    controller.abort(reason);
    await until(()=>first.outcome!==null,'scan abort settles');
    assert.equal(first.outcome.error,reason);
    assert.equal(timers.size,0);
    await until(()=>third.outcome!==null,'scan cancellation admits queued job');
    assert.deepEqual(third.outcome.value,[.25]);assert.equal(decodes,3);
    settleSecond(small);
    await until(()=>second.outcome!==null,'second native result settles');
    assert.deepEqual(second.outcome.value,[.25]);
  }finally{
    controller.abort();secondController.abort();thirdController.abort();settleSecond(small);
    for(const callback of [...timers.values()])callback();
    globalThis.setTimeout=oldTimeout;globalThis.clearTimeout=oldClear;
    if(oldDecoder===undefined)delete globalThis.OfflineAudioContext;else globalThis.OfflineAudioContext=oldDecoder;
    await tick();
  }
});
