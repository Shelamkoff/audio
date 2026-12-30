import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AudioPlayer } from '../src/player.js';
import { Playlist } from '../src/playlist.js';

const ranges = (...pairs) => ({ length:pairs.length, start:i=>pairs[i][0], end:i=>pairs[i][1] });
class Media extends EventTarget {
  paused=true; readyState=0; duration=NaN; currentTime=0; ended=false; seeking=false;
  volume=1; muted=false; playbackRate=1; defaultPlaybackRate=1; error=null;
  buffered=ranges(); seekable=ranges();
  pause(){this.paused=true;}
  load(){this.currentTime=0;this.readyState=0;this.ended=false;this.seekable=ranges();}
  removeAttribute(){this.src='';}
  ready(...pairs){this.duration=pairs.at(-1)[1];this.seekable=ranges(...pairs);this.readyState=4;this.dispatchEvent(new Event('loadedmetadata'));}
}
function setup(){
  const media=new Media();
  const player=new AudioPlayer(media,()=> 'https://example.test/',{playlist:new Playlist([{id:'a',src:'/a.wav'}])});
  return {player,media};
}

test('ordinary subscriber calls have no receiver; explicitly bound subscribers keep theirs',()=>{
  const {player}=setup();
  const seen=[];
  const owner={};
  function record(state){ seen.push([this,state.status,state.volume]); }
  const off=player.subscribe(record);
  player.subscribe(record.bind(owner));
  player.setVolume(.5);
  off();
  player.destroy();
  assert.deepEqual(seen,[[undefined,'loading',.5],[owner,'loading',.5],[owner,'destroyed',.5]]);
});

test('new subscriptions do not receive snapshots committed before registration',()=>{
  const {player}=setup();
  const existing=[],late=[];
  let initial;
  player.subscribe(state=>{
    existing.push(state.volume);
    if(state.volume===.8){
      player.setVolume(.6);
      player.setVolume(.4);
      initial=player.state;
      player.subscribe(next=>late.push(next.volume));
      player.setVolume(.2);
    }
  });
  player.setVolume(.8);
  assert.equal(initial.volume,.4);
  assert.deepEqual(existing,[.8,.6,.4,.2]);
  assert.deepEqual(late,[.2]);
  player.destroy();
});

test('replacement subscriptions skip queued snapshots, but receive destruction once',()=>{
  const {player}=setup();const old=[],replacement=[];
  let off=()=>{};
  player.subscribe(state=>{
    if(state.volume===.8){
      player.setVolume(.6);off();
      player.subscribe(next=>replacement.push(next.status));
      player.destroy();
    }
  });
  off=player.subscribe(state=>old.push(state.status));
  player.setVolume(.8);
  assert.deepEqual(old,[]);
  assert.deepEqual(replacement,['destroyed']);
});

test('seek clamps huge finite targets to the last available interval',async()=>{
  const {player,media}=setup();media.ready([0,10],[20,30],[50,60]);
  player.seek(Number.MAX_VALUE);
  assert.equal(player.state.currentTime,60);
  player.seek(15);assert.equal(player.state.currentTime,10);
  player.seek(16);assert.equal(player.state.currentTime,20);
  player.seek(25);assert.equal(player.state.currentTime,25);
  player.seek(0);
  const session=player.beginScrub();session.preview(Number.MAX_VALUE);
  assert.equal(player.state.scrubTime,60);
  await session.commit();assert.equal(player.state.currentTime,60);
  player.destroy();
});

test('metadata-only playlist edits reuse validated URLs; base changes revalidate atomically',()=>{
  const tracks=new Playlist([
    {id:'a',src:'voice.wav',artwork:'cover.png',title:'Original'},
    {id:'b',src:'https://example.test/other.wav',artwork:'https://example.test/other.png'}
  ]);
  const metadata=tracks.withUpdatedTrack({...tracks.get('a'),title:'Edited'});
  const artwork=metadata.withUpdatedTrack({...metadata.get('a'),artwork:'new.png'});
  const changed=artwork.withUpdatedTrack({...artwork.get('a'),src:'next.wav'});
  let base='https://example.test/one/';
  const media=new Media();
  const player=new AudioPlayer(media,()=>base,{playlist:tracks});
  const NativeURL=globalThis.URL;
  const resolved=[];
  globalThis.URL=class extends NativeURL {constructor(input,base){super(input,base);resolved.push(input);}};
  try{
    media.ready([0,60]);media.currentTime=20;media.dispatchEvent(new Event('timeupdate'));
    player.setPlaylist(metadata);
    assert.deepEqual(resolved,[]);
    assert.equal(player.state.currentTrack.title,'Edited');
    assert.equal(player.state.currentTime,20);
    player.setPlaylist(artwork);
    assert.deepEqual(resolved,['new.png']);
    assert.equal(player.state.currentTime,20);
    resolved.length=0;player.setPlaylist(artwork);
    assert.deepEqual(resolved,[]);
    // Even the same immutable playlist must be revalidated when base changes.
    const before=player.state;
    base='file:///tmp/';
    assert.throws(()=>player.setPlaylist(artwork),TypeError);
    assert.equal(player.state,before);
    assert.equal(media.src,'https://example.test/one/voice.wav');
    resolved.length=0;base='https://example.test/two/';player.setPlaylist(artwork);
    assert.deepEqual(resolved,['voice.wav','new.png','https://example.test/other.wav','https://example.test/other.png']);
    assert.equal(media.src,'https://example.test/two/voice.wav');
    assert.equal(player.state.currentTime,0);
    resolved.length=0;player.setPlaylist(changed);
    assert.deepEqual(resolved,['next.wav']);
    assert.equal(media.src,'https://example.test/two/next.wav');
  }finally{globalThis.URL=NativeURL;player.destroy();}
});

test('unchanged media ranges keep their identity even when a neighboring range changes',()=>{
  const {player,media}=setup();
  media.ready([0,10],[20,30],[50,60]);
  const before=player.state.seekable;
  media.dispatchEvent(new Event('progress'));
  assert.equal(player.state.seekable,before);
  media.seekable=ranges([0,10],[20,35],[50,60]);media.dispatchEvent(new Event('progress'));
  const after=player.state.seekable;
  assert.notEqual(after,before);
  assert.equal(after[0],before[0]);assert.equal(after[2],before[2]);
  assert.notEqual(after[1],before[1]);
  assert.deepEqual(after,[{start:0,end:10},{start:20,end:35},{start:50,end:60}]);
  assert.ok(Object.isFrozen(after)&&after.every(Object.isFrozen));
  media.seekable=ranges([0,10]);media.dispatchEvent(new Event('progress'));
  assert.equal(player.state.seekable[0],before[0]);
  assert.equal(player.state.seekable.length,1);
  media.seekable=ranges();media.dispatchEvent(new Event('progress'));
  assert.deepEqual(player.state.seekable,[]);
  player.destroy();
});

test('large reentrant notification batches preserve order and late subscription boundaries',()=>{
  const {player}=setup();
  const count=20000, received=[],late=[];
  let first=true;
  player.subscribe(()=>{
    if(!first)return;
    first=false;
    for(let i=0;i<count;i++){
      player.setVolume(i%2===0?.2:.3);
      if(i===count-2)player.subscribe(s=>late.push(s.volume));
    }
  });
  player.subscribe(s=>received.push(s.volume));
  player.setVolume(.8);
  assert.equal(received.length,count+1);
  assert.equal(received[0],.8);
  for(let i=0;i<count;i++)assert.equal(received[i+1],i%2===0?.2:.3);
  // A broken boundary can deliver all 20,000 snapshots. Report the count first.
  assert.equal(late.length,1);
  assert.deepEqual(late,[.3]);
  player.destroy();
});

test('unchanged source membership reuses the entire lookup on large metadata edits and moves',()=>{
  const tracks=new Playlist(Array.from({length:10000},(_,i)=>({id:String(i),src:'voice-'+i+'.wav',artwork:'cover-'+i+'.png'})));
  const metadata=tracks.withUpdatedTrack({...tracks.get('5000'),title:'Edited'});
  const moved=metadata.withMovedTrack('5000',0);
  const replaced=moved.withoutTrack('9999').withInsertedTrack(moved.length-1,{id:'new',src:'new.wav',artwork:'new.png'});
  const changed=replaced.withUpdatedTrack({...replaced.get('5000'),src:'updated.wav',artwork:'updated.png'});
  const media=new Media();
  let base='https://example.test/one/';
  const player=new AudioPlayer(media,()=>base,{playlist:tracks});
  player.select('5000');media.ready([0,60]);media.currentTime=20;
  const set=Map.prototype.set;
  let sourceWrites=0;
  try{
    Map.prototype.set=function(key,value){
      if(value&&typeof value==='object'&&Object.hasOwn(value,'url')&&Object.hasOwn(value,'artworkUrl'))sourceWrites++;
      return set.call(this,key,value);
    };
    player.setPlaylist(metadata);
    assert.equal(sourceWrites,0);
    assert.equal(player.state.currentTrack.title,'Edited');
    assert.equal(player.state.currentTime,20);
    player.setPlaylist(moved);
    assert.equal(sourceWrites,0);
    assert.equal(player.state.currentIndex,0);
    assert.equal(player.state.currentTime,20);
    // Equal length is not sufficient: membership must be checked.
    player.setPlaylist(replaced);
    assert.equal(sourceWrites,10000);
    player.select('new');
    assert.equal(player.state.currentSource,'https://example.test/one/new.wav');
    assert.equal(player.state.currentArtwork,'https://example.test/one/new.png');
    assert.throws(()=>player.select('9999'),RangeError);
    player.select('5000');
    sourceWrites=0;
    player.setPlaylist(changed);
    assert.equal(sourceWrites,10000);
    assert.equal(player.state.currentSource,'https://example.test/one/updated.wav');
    assert.equal(player.state.currentArtwork,'https://example.test/one/updated.png');
    // Matching original fields cannot be reused under a different base.
    sourceWrites=0;base='https://example.test/two/';player.setPlaylist(changed);
    assert.equal(sourceWrites,10000);
    assert.equal(player.state.currentSource,'https://example.test/two/updated.wav');
    assert.equal(player.state.currentArtwork,'https://example.test/two/updated.png');
  }finally{Map.prototype.set=set;player.destroy();}
});

test('stable selection snapshots avoid repeated playlist lookups and freezing discarded candidates',()=>{
  const media=new Media();
  const playlist=new Playlist([{id:'a',src:'a.wav',artwork:'cover.png'},{id:'b',src:'b.wav'}]);
  let base='https://example.test/one/';
  const player=new AudioPlayer(media,()=>base,{playlist});
  media.ready([0,60]);
  const initial=player.state;
  const get=Playlist.prototype.get,indexOf=Playlist.prototype.indexOf,freeze=Object.freeze;
  let gets=0,indices=0,freezes=0,timeReads=0,notifications=0,position=0;
  Object.defineProperty(media,'currentTime',{configurable:true,get(){timeReads++;return position;},set(value){position=value;}});
  player.subscribe(state=>{notifications++;assert.ok(Object.isFrozen(state));});
  try{
    Playlist.prototype.get=function(...args){gets++;return get.apply(this,args);};
    Playlist.prototype.indexOf=function(...args){indices++;return indexOf.apply(this,args);};
    Object.freeze=function(value){
      if(value&&Object.hasOwn(value,'playlist')&&Object.hasOwn(value,'playPending'))freezes++;
      return freeze(value);
    };
    for(let i=0;i<1000;i++)media.dispatchEvent(new Event('timeupdate'));
    assert.equal(player.state,initial);
    assert.deepEqual({gets,indices,freezes,timeReads,notifications},{gets:0,indices:0,freezes:0,timeReads:1000,notifications:0});
    for(let i=1;i<=1000;i++){
      position=i/100;media.dispatchEvent(new Event('timeupdate'));
    }
    assert.deepEqual({gets,indices,freezes,timeReads,notifications},{gets:0,indices:0,freezes:1000,timeReads:2000,notifications:1000});
    assert.equal(player.state.currentTime,10);
    assert.equal(player.state.currentTrack,initial.currentTrack);
    assert.equal(player.state.currentIndex,0);
    // Rebase can keep the same playlist/selection yet change resolved URLs.
    base='https://example.test/two/';player.setPlaylist(playlist);
    assert.equal(player.state.currentTrack,initial.currentTrack);
    assert.equal(player.state.currentSource,'https://example.test/two/a.wav');
    assert.equal(player.state.currentArtwork,'https://example.test/two/cover.png');
    assert.equal(player.state.currentIndex,0);
    player.select('b');
    assert.equal(player.state.currentTrack.id,'b');
    assert.equal(player.state.currentIndex,1);
    const edited=playlist.withUpdatedTrack({...playlist.get('b'),title:'Updated'}).withMovedTrack('b',0);
    player.setPlaylist(edited);
    assert.equal(player.state.currentTrack.title,'Updated');
    assert.equal(player.state.currentIndex,0);
    assert.equal(player.state.currentArtwork,null);
    assert.ok(Object.isFrozen(player.state));
  }finally{
    Playlist.prototype.get=get;Playlist.prototype.indexOf=indexOf;Object.freeze=freeze;
    player.destroy();
  }
});
