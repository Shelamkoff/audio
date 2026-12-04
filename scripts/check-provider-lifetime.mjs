// Externally rooted, noncooperative provider promises must retain neither
// destroyed controllers nor their immutable metadata records.
import assert from 'node:assert/strict';
import { AudioPlayer } from '../src/player.js';
import { Playlist, bindAudioWaveforms } from '../src/index.js';

assert.equal(typeof global.gc,'function','Run with node --expose-gc');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const ranges={length:0};
class Media extends EventTarget {
  currentTime=0;duration=NaN;readyState=0;paused=true;ended=false;seeking=false;
  seekable=ranges;buffered=ranges;volume=1;muted=false;playbackRate=1;defaultPlaybackRate=1;error=null;
  pause(){this.paused=true;}
  load(){}
  removeAttribute(){this.src='';}
}
const jobs=[],refs=[],handles=[];
async function createCases(){
  for(let i=0;i<100;i++){
    const player=new AudioPlayer(new Media(),()=> 'https://example.test/',{playlist:new Playlist([{id:'track-'+i,src:'/voice.wav',title:'Unique metadata '+i}])});
    const track=player.state.currentTrack;
    let resolve,reject;
    const promise=new Promise((ok,fail)=>{resolve=ok;reject=fail;});
    jobs.push({promise,resolve,reject});
    let started=false,signal;
    const off=bindAudioWaveforms(player,{load:(_,s)=>{started=true;signal=s;return promise;}});
    await tick();assert.equal(started,true);
    if(i%2===0)off();
    player.destroy();
    assert.equal(signal.aborted,true);
    handles.push(off);
    refs.push({track:new WeakRef(track),player:new WeakRef(player)});
  }
}
await createCases();
for(let i=0;i<12;i++){await tick();global.gc();}
await tick();
const tracks=refs.filter(ref=>ref.track.deref()).length;
const controllers=refs.filter(ref=>ref.player.deref()).length;
assert.deepEqual({tracks,controllers},{tracks:0,controllers:0},'Retained canceled provider tracks: '+tracks+'/100; controllers: '+controllers+'/100');
for(const off of handles)off();
for(let i=0;i<jobs.length;i++){
  if(i%2===0)jobs[i].resolve([.5]);else jobs[i].reject(Error('obsolete provider failure'));
}
await tick();
console.log('PASS: 100 canceled provider metadata records and controllers collectible with 100 pending provider promises and retained handles');
