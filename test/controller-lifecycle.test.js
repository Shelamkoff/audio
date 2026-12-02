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
