import assert from 'node:assert/strict';
import {loadAudioWaveform,createWaveformPeaks} from '../src/index.js';
import {PlaybackOrder} from '../src/playback-order.js';

// Deterministic independent checks, run once per CI pass, not once per mutant.
// Fixed seed and case numbers make failures reproducible without dependencies.
const seed=0x5cafa47;
function generator(initial){
  let value=initial>>>0;
  return ()=>{value^=value<<13;value^=value>>>17;value^=value<<5;return value>>>0;};
}
const random=generator(seed),shuffleRandom=generator(0xa197dea1);
const choose=values=>values[random()%values.length];
const encoder=new TextEncoder();
const u32=0x100000000;

function chunk(tag,bytes){
  const result=new Uint8Array(8+bytes.length+(bytes.length%2));
  result.set(encoder.encode(tag));
  new DataView(result.buffer).setUint32(4,bytes.length,true);
  result.set(bytes,8);
  return result;
}
function riff(chunks){
  const result=new Uint8Array(12+chunks.reduce((total,x)=>total+x.length,0));
  result.set(encoder.encode('RIFF'));
  result.set(encoder.encode('WAVE'),8);
  new DataView(result.buffer).setUint32(4,result.length-8,true);
  let offset=12;
  for(const item of chunks){result.set(item,offset);offset+=item.length;}
  return result;
}
function generateWav(frames,channels,bits,floating,rate,extras=true){
  const width=bits/8,bytes=new Uint8Array(frames*channels*width),data=new DataView(bytes.buffer);
  const values=new Float64Array(frames*channels);
  const format=new Uint8Array(extras&&random()%2?18:16),header=new DataView(format.buffer);
  header.setUint16(0,floating?3:1,true);header.setUint16(2,channels,true);
  header.setUint32(4,rate,true);header.setUint32(8,rate*channels*width,true);
  header.setUint16(12,channels*width,true);header.setUint16(14,bits,true);
  for(let i=0;i<values.length;i++){
    const offset=i*width,word=random();
    if(floating){
      const value=i%127===0?1.5:i%131===0?-1.5:Math.fround((word/u32-.5)*3);
      data.setFloat32(offset,value,true);values[i]=value;
    }else{
      const scale=2**(bits-1);
      const value=i%127===0?-scale:i%131===0?scale-1:(word%(2*scale))-scale;
      if(bits===8)data.setUint8(offset,value+scale);
      else if(bits===16)data.setInt16(offset,value,true);
      else if(bits===24){
        data.setUint8(offset,value&255);data.setUint8(offset+1,(value>>8)&255);
        data.setUint8(offset+2,(value>>16)&255);
      }else data.setInt32(offset,value,true);
      values[i]=value/scale;
    }
  }
  const chunks=[chunk('fmt ',format),chunk('data',bytes)];
  if(extras&&random()%2)chunks.splice(1,0,chunk('JUNK',Uint8Array.of(9,8,7)));
  if(extras&&random()%2)chunks.reverse();
  return {bytes:riff(chunks),values};
}

// Frame-major oracle: derive the destination bin from its inverse boundary
// mapping rather than reproducing the implementation's bin-major scan.
function frameOracle(frames,channels,bins,sample){
  const count=Math.min(frames,bins),result=Array(count).fill(0);
  for(let frame=0;frame<frames;frame++){
    const bin=Math.floor(((frame+1)*count-1)/frames);
    for(let channel=0;channel<channels;channel++)
      result[bin]=Math.max(result[bin],Math.min(1,Math.abs(sample(frame,channel))));
  }
  return result;
}
const pcmOptions=(bytes,frames,channels,rate,bins)=>({
  mode:'pcm-wav',timeoutMs:null,maxBytes:bytes.length,maxSamples:frames*channels,maxDuration:frames/rate,bins
});
let validCases=0,peakChecks=0,pcmSamples=0,invalidCases=0,nativeCalls=0,nativeSamples=0;
const oldDecoder=globalThis.OfflineAudioContext;
try{
  globalThis.OfflineAudioContext=class{
    constructor(){nativeCalls++;assert.fail('strict PCM mode invoked a native decoder');}
  };
  async function checkValid(frames,channels,bits,floating,rate,bins,extras=true){
    const fixture=generateWav(frames,channels,bits,floating,rate,extras);
    const opts=pcmOptions(fixture.bytes,frames,channels,rate,bins);
    // Exercise structural option objects as well as ordinary object literals.
    const options=validCases%3===0?Object.create(opts):validCases%3===1
      ?Object.defineProperties({},Object.fromEntries(Object.entries(opts).map(([key,value])=>[key,{value}])))
      :opts;
    const source=new Blob([fixture.bytes]);
    const actual=await loadAudioWaveform(source,options);
    const expected=frameOracle(frames,channels,bins,(frame,channel)=>fixture.values[frame*channels+channel]);
    assert.deepEqual(actual,expected,'PCM oracle case '+validCases+' ('+[frames,channels,bits,floating,rate,bins].join(',')+')');
    assert.ok(Object.isFrozen(actual));
    validCases++;peakChecks+=expected.length;pcmSamples+=fixture.values.length;
    return {source,opts,fixture};
  }
  for(let i=0;i<600;i++){
    const frames=1+random()%1400,channels=1+random()%7,bits=[8,16,24,32,32][i%5];
    const rate=choose([8000,16000,22050,44100,48000]),bins=1+random()%512;
    const {source,opts}=await checkValid(frames,channels,bits,i%5===4,rate,bins);
    if(i%30===0&&opts.maxSamples>1){
      await assert.rejects(loadAudioWaveform(source,{...opts,maxSamples:opts.maxSamples-1}),RangeError);
      invalidCases++;
    }
  }
  for(const [frames,channels,bins] of [[262144,1,511],[262145,1,512],[131073,2,97],[87382,3,511],[262145,2,1],[131074,4,512],[100000,8,499]])
    await checkValid(frames,channels,16,false,48000,bins,false);
  const fixture=generateWav(11,2,16,false,48000,false).bytes;
  for(let length=0;length<fixture.length;length++){
    await assert.rejects(loadAudioWaveform(new Blob([fixture.subarray(0,length)]),{mode:'pcm-wav',timeoutMs:null}),
      error=>error.name==='EncodingError'||error.name==='TypeError','truncation '+length);
    invalidCases++;
  }
  // These mutations independently guarantee an invalid container header;
  // arbitrary sample changes are legal and must not be treated as corruption.
  for(let i=0;i<1000;i++){
    const broken=fixture.slice(),view=new DataView(broken.buffer);
    switch(i%7){
      case 0: broken[random()%4]^=1+random()%255;break;
      case 1: broken[8+random()%4]^=1+random()%255;break;
      case 2: view.setUint32(4,fixture.length-8+1+random()%4096,true);break;
      case 3: view.setUint32(16,0xffffffff-random()%4096,true);break;
      case 4: view.setUint16(22,0,true);break;
      case 5: view.setUint16(32,0,true);break;
      case 6: view.setUint32(40,0xffffffff-random()%4096,true);break;
    }
    await assert.rejects(loadAudioWaveform(new Blob([broken]),{mode:'pcm-wav',timeoutMs:null}),{name:'EncodingError'},'bad header '+i);
    invalidCases++;
  }
  assert.equal(nativeCalls,0);
  let decoded;
  globalThis.OfflineAudioContext=class{async decodeAudioData(){return decoded;}};
  for(const [frames,channels,bins] of [[262143,1,512],[262144,1,97],[262145,1,512],[87382,3,511],[131074,4,97],[200003,2,1],[100000,8,499]]){
    const data=Array.from({length:channels},()=>Float32Array.from({length:frames},()=>((random()/u32)-.5)*3));
    decoded={length:frames,duration:frames/16000,numberOfChannels:channels,getChannelData:index=>data[index]};
    const expected=frameOracle(frames,channels,bins,(frame,channel)=>data[channel][frame]);
    assert.deepEqual(createWaveformPeaks(data,bins),expected,'synchronous PCM oracle');
    assert.deepEqual(await loadAudioWaveform(new Blob(['encoded']),{bins,timeoutMs:null,maxDuration:frames/16000,maxSamples:frames*channels}),expected,'cooperative PCM oracle');
    nativeSamples+=frames*channels;peakChecks+=expected.length*2;
  }
}finally{
  if(oldDecoder===undefined)delete globalThis.OfflineAudioContext;else globalThis.OfflineAudioContext=oldDecoder;
}
console.log('PASS: independent PCM oracle',JSON.stringify({seed,validCases,pcmSamples,nativeSamples,peakChecks,invalidCases,nativeCalls}));

// Independent navigation oracle uses linear search instead of the cached
// production map. Randomized edits check membership and survivor ordering;
// no assertion depends on one particular shuffle permutation.
const pool=Array.from({length:12},(_,i)=>'id-'+i);
const order=new PlaybackOrder([],()=>shuffleRandom()/u32);
let canonical=[],selected=null,shuffled=false,queries=0;
for(let step=0;step<1500;step++){
  const before=order.ids.slice();
  switch(random()%4){
    case 0:{
      const wasShuffled=shuffled;
      shuffled=!shuffled;
      order.setShuffle(shuffled,selected);
      if(shuffled&&!wasShuffled&&selected!==null)assert.equal(order.ids[0],selected,'shuffle lead '+step);
      break;
    }
    case 1: {
      selected=canonical.length?choose(canonical):null;
      order.setShuffle(shuffled,selected);
      assert.deepEqual(order.ids,before,'unchanged mode '+step);
      break;
    }
    default:{
      const next=pool.filter(()=>random()%3!==0);
      // A deterministic permutation of the next canonical membership.
      for(let i=next.length-1;i>0;i--){const j=random()%(i+1);[next[i],next[j]]=[next[j],next[i]];}
      const retained=selected!==null&&next.includes(selected)&&random()%2===0;
      selected=retained?selected:next[0]??null;
      order.replace(next,selected,retained);canonical=next;
      if(shuffled){
        const survivors=before.filter(id=>next.includes(id)&& (retained||id!==selected));
        assert.deepEqual(order.ids.filter(id=>survivors.includes(id)),survivors,'survivor order '+step);
        if(!retained&&selected!==null)assert.equal(order.ids[0],selected,'replacement lead '+step);
      }
    }
  }
  assert.equal(order.shuffle,shuffled);
  assert.ok(Object.isFrozen(order.ids));
  assert.deepEqual([...order.ids].sort(),[...canonical].sort(),'membership '+step);
  if(!shuffled)assert.deepEqual(order.ids,canonical,'canonical order '+step);
  const ids=order.ids;
  for(const id of [...canonical,'missing',null])for(const repeat of ['off','one','all']){
    const index=ids.indexOf(id);
    const adjacent=direction=>{
      if(index<0||ids.length<2)return null;
      const target=index+direction;
      if(target<0)return repeat==='all'?ids[ids.length-1]:null;
      if(target>=ids.length)return repeat==='all'?ids[0]:null;
      return ids[target];
    };
    for(const direction of [-1,1]){
      assert.equal(order.adjacent(id,direction,repeat),adjacent(direction),'adjacent '+step);
      queries++;
    }
    const natural=index<0?null:repeat==='one'||(repeat==='all'&&ids.length===1)?id:adjacent(1);
    assert.equal(order.afterEnd(id,repeat),natural,'natural end '+step);queries++;
  }
}
console.log('PASS: traversal oracle',JSON.stringify({steps:1500,queries}));
