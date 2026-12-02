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
}
await createCases();
// Do not retain loop-local values or call WeakRef.deref() during GC cycles.
for(let i=0;i<12;i++){await tick();global.gc();}
await tick();
const retained=cases.filter(c=>c.player.deref()||c.media.deref()).map(c=>c.label);
assert.deepEqual(retained,[],`Retained objects: ${retained.length}/${cases.length}`);
// Keep handles live through the check and exercise their idempotent behavior.
for(const handle of kept){if(Array.isArray(handle)){handle[0]();await handle[1].commit();await handle[1].cancel();}else if(handle)handle();}
for(const job of promises)job.resolve([.5]);
await tick();
console.log(`PASS: ${cases.length} player/media pairs collectible with ${kept.filter(Boolean).length} retained handles and ${promises.length} pending provider promises`);
