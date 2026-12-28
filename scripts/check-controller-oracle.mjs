import assert from 'node:assert/strict';
import { AudioPlayer } from '../src/player.js';
import { Playlist } from '../src/index.js';

// A controlled media element, not a second implementation of AudioPlayer.
// Native requests remain independently settleable after supersession.
const ranges=(pairs=[])=>({length:pairs.length,start:i=>pairs[i][0],end:i=>pairs[i][1]});
class Media extends EventTarget {
  src='';preload='';loop=false;
  paused=true;ended=false;seeking=false;readyState=0;duration=NaN;
  position=0;seekable=ranges();buffered=ranges();error=null;
  volume=1;muted=false;playbackRate=1;defaultPlaybackRate=1;
  requests=[];active=null;listeners=new Map();loads=0;
  addEventListener(type,listener,options){
    super.addEventListener(type,listener,options);
    if(!this.listeners.has(type))this.listeners.set(type,new Set());
    this.listeners.get(type).add(listener);
  }
  removeEventListener(type,listener,options){
    super.removeEventListener(type,listener,options);
    this.listeners.get(type)?.delete(listener);
  }
  get listenerCount(){return [...this.listeners.values()].reduce((n,set)=>n+set.size,0);}
  get currentTime(){return this.position;}
  set currentTime(value){this.position=value;if(value<this.duration)this.ended=false;}
  fire(type){this.dispatchEvent(new Event(type));}
  load(){
    this.loads++;this.pause();this.ended=false;this.seeking=false;
    this.duration=NaN;this.position=0;this.readyState=0;
    this.error=null;this.seekable=ranges();this.buffered=ranges();
  }
  removeAttribute(name){if(name==='src')this.src='';}
  pause(){this.paused=true;this.active=null;}
  play(){
    if(this.ended){this.position=0;this.ended=false;}
    this.paused=false;
    let resolve,reject;
    const promise=new Promise((ok,fail)=>{resolve=ok;reject=fail;});
    const request={resolve,reject,settled:false};
    this.requests.push(request);this.active=request;
    return promise;
  }
  settle(request,success){
    if(request.settled)return;
    request.settled=true;
    if(this.active===request){
      this.active=null;
      if(!success)this.paused=true;
    }
    if(success)request.resolve();else request.reject(new DOMException('Controlled native rejection','AbortError'));
  }
  ready(duration,pairs){
    this.duration=duration;this.readyState=4;
    this.seekable=ranges(pairs);this.buffered=ranges(pairs);
    this.fire('loadedmetadata');
  }
  end(){
    this.position=Number.isFinite(this.duration)?this.duration:this.position;
    this.ended=true;this.pause();this.fire('ended');
  }
}
const playlist=(...ids)=>new Playlist(ids.map(id=>({id,src:'/'+id+'.wav'})));
const create=()=>{const media=new Media();return {media,player:new AudioPlayer(media,()=> 'https://example.test/',{playlist:playlist('a','b','c')})};};
const tick=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
function observe(promise){
  const result={done:false,value:undefined,error:undefined};
  promise.then(value=>{result.done=true;result.value=value;},error=>{result.done=true;result.error=error;});
  return result;
}
function generator(seed){
  let x=seed>>>0;
  return ()=>{x^=x<<13;x^=x>>>17;x^=x<<5;return x>>>0;};
}
// Explicit stale-settlement matrix. A superseded request cannot publish an
// error, start/stop a new resource, or settle a newer request.
let raceCases=0;
for(const command of ['pause','stop','select','replace','destroy','play-other']){
  for(const success of [false,true])for(const restart of [false,true]){
    if(command==='destroy'&&restart)continue;
    const {media,player}=create();
    try{
      media.ready(60,[[0,60]]);
      const old=observe(player.play()),native=media.requests[0];
      let next=null;
      switch(command){
        case 'pause':player.pause();break;
        case 'stop':player.stop();break;
        case 'select':player.select('b');break;
        case 'replace':player.setPlaylist(playlist('c'));break;
        case 'destroy':player.destroy();break;
        case 'play-other':next=observe(player.play('b'));break;
      }
      if(restart&&!next)next=observe(player.play());
      await tick();
      assert.equal(old.done,true,'superseded public request must settle: '+command);
      assert.equal(old.error?.name,'AbortError');
      const snapshot=player.state,nativeCount=media.requests.length,loads=media.loads;
      const paused=media.paused,notifications=[];
      const off=snapshot.status==='destroyed'?()=>{}:player.subscribe(state=>notifications.push(state));
      media.settle(native,success);
      await tick();
      assert.equal(player.state,snapshot,'stale settlement changed state: '+command);
      assert.equal(media.requests.length,nativeCount);assert.equal(media.loads,loads);
      assert.equal(media.paused,paused);assert.equal(notifications.length,0);
      if(next){
        assert.equal(next.done,false,'obsolete native request settled the newer play');
        const fresh=media.requests.at(-1);
        assert.notEqual(fresh,native);
        media.settle(fresh,true);await tick();
        assert.equal(next.done,true);assert.equal(next.error,undefined);
        assert.equal(player.state.status,'playing');
      }
      off();raceCases++;
    }finally{
      player.destroy();
      for(const request of media.requests)media.settle(request,true);
      await tick();
    }
  }
}
console.log('PASS: stale native settlement matrix',JSON.stringify({raceCases}));

// Seeded state-space exploration. The source of random commands and native
// outcomes is independent of the production shuffle implementation.
const seed=0x9fe5d6a1,random=generator(seed),shuffleRandom=generator(0x13b82e79);
const pick=values=>values[random()%values.length];
const oldRandom=Math.random;
Math.random=()=>shuffleRandom()/0x100000000;
let sequences=0,commands=0,checks=0,notifications=0,settledRequests=0,naturalEnds=0,seekChecks=0;
function verify(condition,message){checks++;assert.ok(condition,message);}
function clamp(target,pairs){
  // Independent endpoint search, including gaps and earlier-endpoint ties.
  if(pairs.some(([start,end])=>start<=target&&target<=end))return target;
  return pairs.flat().reduce((best,value)=>{
    const difference=Math.abs(value-target),old=Math.abs(best-target);
    return difference<old||difference===old&&value<best?value:best;
  },pairs[0][0]);
}
function snapshotChecks(player,media,context){
  const s=player.state,track=s.currentTrack;
  verify(Object.isFrozen(s)&&Object.isFrozen(s.playlist)&&Object.isFrozen(s.buffered)&&Object.isFrozen(s.seekable),context+' immutable snapshot');
  verify(s.buffered.every(Object.isFrozen)&&s.seekable.every(Object.isFrozen),context+' immutable ranges');
  verify(track===null?s.currentIndex===-1:s.playlist.at(s.currentIndex)===track,context+' selection index');
  verify(track===null?s.currentSource===null:s.currentSource==='https://example.test'+track.src,context+' resolved source');
  verify(track===null||Object.isFrozen(track),context+' immutable track');
  verify(track!==null||(!s.canNext&&!s.canPrevious&&!s.playPending),context+' empty transport');
  verify(s.scrubTime===null||!s.playPending,context+' exclusive scrub');
  verify(s.scrubTime===null||s.seekable.some(x=>x.start<=s.scrubTime&&s.scrubTime<=x.end),context+' clamped scrub');
  verify(s.status!=='error'||(!s.playPending&&!s.buffering&&!s.seeking&&s.scrubTime===null),context+' error flags');
  verify(Number.isFinite(s.currentTime)&&s.currentTime>=0,context+' valid time');
  verify(s.duration===null||Number.isFinite(s.duration)&&s.duration>=0,context+' valid duration');
  verify(s.volume>=0&&s.volume<=1&&s.volume===media.volume,context+' native volume');
  verify(s.muted===media.muted&&s.playbackRate===media.playbackRate,context+' native settings');
  verify(s.isLive===(track!==null&&media.duration===Infinity),context+' live flag');
  if(track!==null){
    verify(s.currentTime===media.currentTime,context+' actual native time');
    verify(s.seekable.length===media.seekable.length&&s.seekable.every((r,i)=>r.start===media.seekable.start(i)&&r.end===media.seekable.end(i)),context+' native seekable ranges');
  }
}
try{
  for(let trial=0;trial<100;trial++){
    const {player,media}=create(),scrubs=[],publicRequests=[];
    const published=[];
    player.subscribe(state=>published.push(state));
    const track=promise=>publicRequests.push(observe(promise));
    try{
      for(let step=0;step<200;step++){
        const op=random()%25,context='seed '+seed+' trial '+trial+' step '+step+' op '+op;
        const before=player.state;
        try{
          switch(op){
            case 0:track(player.play());break;
            case 1:if(before.playlist.length)track(player.play(pick(before.playlist.tracks).id));break;
            case 2:player.pause();break;
            case 3:player.stop();break;
            case 4:track(player.next());break;
            case 5:track(player.previous());break;
            case 6:player.setRepeat(pick(['off','one','all']));break;
            case 7:player.setShuffle(!before.shuffle);break;
            case 8:player.setMuted(!before.muted);break;
            case 9:player.setVolume((random()%101)/100);break;
            case 10:player.setPlaybackRate(pick([.5,.75,1,1.25,1.5,2]));break;
            case 11:{
              if(!before.currentTrack||media.error)break;
              const duration=pick([0,.125,12,120,NaN,Infinity]);
              const pairs=duration===0?[]:duration===.125?[[0,.125]]:duration===Infinity?[[10,25]]:duration===12?[[0,3],[7,12]]:[[0,60]];
              media.ready(duration,pairs);break;
            }
            case 12:{
              if(!before.currentTrack||media.error||before.status==='error'||!before.seekable.length)break;
              const target=random()%150,expected=clamp(target,before.seekable.map(r=>[r.start,r.end]));
              player.seek(target);verify(media.currentTime===expected,context+' independent seek oracle');seekChecks++;break;
            }
            case 13:
              if(before.currentTrack&&!media.error&&before.status!=='error'&&before.seekable.length)scrubs.push(player.beginScrub());
              break;
            case 14:if(scrubs.length)pick(scrubs).preview(random()%150);break;
            case 15:if(scrubs.length)track(pick(scrubs).commit());break;
            case 16:if(scrubs.length)track(pick(scrubs).cancel());break;
            case 17:
              if(before.currentTrack&&!media.paused&&!media.error){media.end();naturalEnds++;}
              break;
            case 18:{
              const pending=media.requests.filter(request=>!request.settled);
              if(pending.length)media.settle(pick(pending),random()%4!==0);
              break;
            }
            case 19:media.fire(pick(['progress','durationchange','waiting','playing','timeupdate','seeked','ended']));break;
            case 20:player.setPlaylist(playlist(...['a','b','c','d'].filter(()=>random()%3!==0)));break;
            case 21:
              if(before.currentTrack)player.setPlaylist(before.playlist.withUpdatedTrack({...before.currentTrack,title:'Metadata '+step}));
              break;
            case 22:
              if(before.currentTrack){media.error={code:pick([1,2,3,4])};media.pause();media.fire('error');}
              break;
            case 23:
              if(before.currentTrack&&!media.paused){media.pause();media.fire('pause');}
              break;
            case 24:
              if(before.currentTrack&&!media.error){
                // Progress can precede metadata. At HAVE_NOTHING there is no seekable timeline.
                media.seekable=ranges(random()%2 || media.readyState===0 ? [] : [[2,5],[8,11]]);
                media.fire('progress');
              }
              break;
          }
        }catch(error){
          // A stale scrub handle and an explicitly unavailable native range
          // can reject an operation. Unexpected errors must fail this gate.
          if(error.name!=='InvalidStateError'&&error.name!=='RangeError')throw error;
        }
        await tick();
        snapshotChecks(player,media,context);
        for(const state of published){
          verify(Object.isFrozen(state),context+' published snapshot frozen');
          notifications++;
        }
        published.length=0;commands++;
      }
      player.destroy();
      await tick();
      verify(publicRequests.every(request=>request.done),'all public requests settle without native completion, trial '+trial);
      verify(scrubs.every(session=>!session.active),'stale scrub handles inactive, trial '+trial);
      verify(media.listenerCount===0,'media listeners detached, trial '+trial);
      const destroyed=player.state;
      verify(destroyed.status==='destroyed'&&destroyed.currentTrack===null&&!destroyed.playPending,'destroyed snapshot, trial '+trial);
      for(const request of media.requests)media.settle(request,random()%2===0);
      await tick();
      verify(player.state===destroyed,'late settlements cannot change destroyed state, trial '+trial);
      settledRequests+=publicRequests.length;
      sequences++;
    }finally{
      player.destroy();
      for(const request of media.requests)media.settle(request,true);
      await tick();
    }
  }
}finally{Math.random=oldRandom;}
console.log('PASS: controller sequence invariants',JSON.stringify({seed,sequences,commands,checks,notifications,settledRequests,naturalEnds,seekChecks}));
