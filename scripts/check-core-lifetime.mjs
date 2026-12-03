// Run with Node --expose-gc. Reachability checks are deliberately separate
// from the ordinary unit suite and do not claim a universal heap bound.
import assert from 'node:assert/strict';
import { AudioPlayer } from '../src/player.js';
import { Playlist, bindAudioWaveforms } from '../src/index.js';

assert.equal(typeof global.gc,'function','Run with node --expose-gc');
const ranges={length:1,start:()=>0,end:()=>60};
class Media extends EventTarget {
  currentTime=0;duration=60;readyState=4;paused=true;ended=false;seeking=false;
  seekable=ranges;buffered=ranges;volume=1;muted=false;playbackRate=1;defaultPlaybackRate=1;error=null;
  listeners=new Set();loads=0;
  addEventListener(type,callback,options){super.addEventListener(type,callback,options);this.listeners.add(type);}
  removeEventListener(type,callback,options){super.removeEventListener(type,callback,options);this.listeners.delete(type);}
  pause(){this.paused=true;}
  load(){this.loads++;}
  removeAttribute(){this.src='';}
}
const playlist=new Playlist([{id:'a',src:'/a.wav'}]);
function create(){const media=new Media();return {media,player:new AudioPlayer(media,()=> 'https://example.test/',{playlist})};}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const cases=[];
// These promises remain strongly rooted even after their binding is disposed.
// A provider is not required to cooperate with AbortSignal for publication
// to be suppressed and the library's own references to be detached.
const promises=[];
const nativePromises=[];
const kept=[];
function record(label,player,media,handle){
  cases.push({label,player:new WeakRef(player),media:new WeakRef(media)});
  kept.push(handle);
}
async function createCases(){
  for(let i=0;i<20;i++){
    const {player,media}=create();record('control',player,media,null);
    player.destroy();assert.equal(media.listeners.size,0);
  }
  for(let i=0;i<100;i++){
    const {player,media}=create();
    const off=player.subscribe(()=>{});
    const scrub=player.beginScrub();scrub.preview(5);
    switch(i%5){
      case 0:off();await scrub.commit();break;
      case 1:player.pause();break;
      case 2:player.seek(3);break;
      case 3:player.beginScrub();break;
      case 4:media.seekable={length:0};media.dispatchEvent(new Event('progress'));break;
    }
    assert.equal(scrub.active,false);
    record('subscription + stale scrub',player,media,[off,scrub]);
    player.destroy();assert.equal(media.listeners.size,0);
  }
  for(let i=0;i<100;i++){
    const {player,media}=create();
    let resolve;
    const promise=new Promise(ok=>{resolve=ok;});promises.push({promise,resolve});
    let signal;
    const off=bindAudioWaveforms(player,{load:(_,s)=>{signal=s;return promise;}});
    await tick();assert.ok(signal);
    if(i%2===0)off();
    player.destroy();assert.equal(signal.aborted,true);assert.equal(media.listeners.size,0);
    record('disposed binding with pending provider',player,media,off);
  }
  for(let i=0;i<100;i++){
    const {player,media}=create();
    let resolve,reject;
    const native=new Promise((ok,fail)=>{resolve=ok;reject=fail;});
    nativePromises.push({native,resolve,reject});
    media.play=()=>{media.paused=false;return native;};
    const request=player.play();
    // Attach the rejection observer before synchronously canceling.
    const rejected=assert.rejects(request,{name:i%3===2?'NetworkError':'AbortError'});
    if(i%3===0)player.pause();
    else if(i%3===1)player.destroy();
    else{media.error={code:2};media.dispatchEvent(new Event('progress'));}
    await rejected;
    player.destroy();assert.equal(media.listeners.size,0);
    record('superseded pending native play',player,media,null);
  }
}
await createCases();
// Do not retain loop-local values or call WeakRef.deref() during GC cycles.
for(let i=0;i<12;i++){await tick();global.gc();}
await tick();
const retained=cases.flatMap(c=>{
  const player=!!c.player.deref(),media=!!c.media.deref();
  return player||media?[{scenario:c.label,player,media}]:[];
});
assert.deepEqual(retained,[],`Retained pairs: ${retained.length}/${cases.length}; controllers: ${retained.filter(c=>c.player).length}; media: ${retained.filter(c=>c.media).length}`);
// Keep handles live through the check and exercise their idempotent behavior.
for(const handle of kept){if(Array.isArray(handle)){handle[0]();await handle[1].commit();await handle[1].cancel();}else if(handle)handle();}
for(const job of promises)job.resolve([.5]);
for(let i=0;i<nativePromises.length;i++){
  const job=nativePromises[i];
  if(i%2===0)job.resolve();else job.reject(new DOMException('late failure','NotSupportedError'));
}
await tick();
console.log(`PASS: ${cases.length} player/media pairs collectible with ${kept.filter(Boolean).length} retained handles, ${promises.length} pending provider promises and ${nativePromises.length} pending native play promises`);
