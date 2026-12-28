import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AudioPlayer } from '../src/player.js';
import { Playlist, bindAudioWaveforms } from '../src/index.js';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(){
  class Media extends EventTarget {
    currentTime=0;duration=NaN;readyState=0;paused=true;ended=false;seeking=false;
    seekable={length:0};buffered={length:0};volume=1;muted=false;playbackRate=1;defaultPlaybackRate=1;error=null;loads=0;
    pause(){this.paused=true;}
    load(){this.loads++;}
    removeAttribute(){this.src='';}
  }
  let base='https://example.test/one/';
  const media=new Media(),playlist=new Playlist([{id:'a',src:'voice.wav'}]);
  const player=new AudioPlayer(media,()=>base,{playlist});
  return {player,media,setBase(value){base=value;}};
}

test('rebasing the same relative track invalidates pending analysis of the old resolved URL',async()=>{
  const {player,media,setBase}=fixture();const jobs=[];
  const off=bindAudioWaveforms(player,{load:(track,signal,source)=>new Promise(resolve=>jobs.push({track,signal,source,resolve}))});
  try{
    await tick();assert.equal(jobs.length,1);
    setBase('https://example.test/two/');player.setPlaylist(player.state.playlist);await tick();
    assert.equal(media.src,'https://example.test/two/voice.wav');
    assert.equal(jobs[0].signal.aborted,true);
    assert.equal(jobs.length,2);
    assert.equal(jobs[0].source,'https://example.test/one/voice.wav');
    assert.equal(jobs[1].source,media.src);
    jobs[0].resolve([.1]);await tick();assert.equal(player.state.currentTrack.waveform,undefined);
    jobs[1].resolve([.8]);await tick();assert.deepEqual(player.state.currentTrack.waveform,[.8]);
  }finally{off();player.destroy();}
});

test('publishing analysis does not silently rebase the active recording',async()=>{
  const {player,media,setBase}=fixture();let resolve;
  const off=bindAudioWaveforms(player,{load:()=>new Promise(ok=>{resolve=ok;})});
  try{
    await tick();const loads=media.loads;
    setBase('https://example.test/two/');resolve([.6]);await tick();
    assert.equal(media.src,'https://example.test/one/voice.wav');
    assert.equal(media.loads,loads);
    assert.deepEqual(player.state.currentTrack.waveform,[.6]);
  }finally{off();player.destroy();}
});

test('generated waveform follows its resolved URL across immutable metadata edits',async()=>{
  const {player,media,setBase}=fixture();const calls=[];
  const off=bindAudioWaveforms(player,{load:(_,signal,source)=>{calls.push(source);return source.includes('/one/')?[.2]:[.9];}});
  try{
    await tick();const first=player.state.currentTrack.waveform;
    assert.deepEqual(first,[.2]);assert.equal(player.state.currentSource,media.src);
    player.setPlaylist(player.state.playlist.withUpdatedTrack({...player.state.currentTrack,title:'Renamed'}));
    assert.equal(player.state.currentTrack.waveform,first);
    assert.equal(calls.length,1);
    setBase('https://example.test/two/');player.setPlaylist(player.state.playlist);
    assert.equal(player.state.currentTrack.waveform,undefined);
    await tick();assert.deepEqual(player.state.currentTrack.waveform,[.9]);
    assert.deepEqual(calls,['https://example.test/one/voice.wav','https://example.test/two/voice.wav']);
    player.setPlaylist(new Playlist());assert.equal(player.state.currentSource,null);
  }finally{off();player.destroy();}
  assert.equal(player.state.currentSource,null);
});

test('fresh host-provided waveform stays authoritative during a source replacement',async()=>{
  const {player,setBase}=fixture();let calls=0;
  const off=bindAudioWaveforms(player,{load:()=>{calls++;return [.3];}});
  try{
    await tick();assert.equal(calls,1);
    setBase('https://example.test/two/');
    const waveform=[.3];
    player.setPlaylist(player.state.playlist.withUpdatedTrack({...player.state.currentTrack,waveform}));
    waveform[0]=.8;
    await tick();assert.equal(calls,1);
    assert.deepEqual(player.state.currentTrack.waveform,[.3]);
  }finally{off();player.destroy();}
});

test('equivalent relative and absolute URL spellings keep the same pending analysis',async()=>{
  const {player,media}=fixture();const jobs=[];
  const off=bindAudioWaveforms(player,{load:(_,signal,source)=>new Promise(resolve=>jobs.push({signal,source,resolve}))});
  try{
    await tick();const loads=media.loads;
    player.setPlaylist(player.state.playlist.withUpdatedTrack({...player.state.currentTrack,src:'https://example.test/one/voice.wav'}));
    await tick();assert.equal(jobs.length,1);assert.equal(jobs[0].signal.aborted,false);assert.equal(media.loads,loads);
    jobs[0].resolve([.7]);await tick();assert.deepEqual(player.state.currentTrack.waveform,[.7]);
  }finally{off();player.destroy();}
});

test('disposing the binding from a waveform accessor prevents publication',async()=>{
  const {player}=fixture();let off=()=>{};
  const waveform=[.5];Object.defineProperty(waveform,0,{get(){off();return .5;}});
  off=bindAudioWaveforms(player,{load:()=>waveform});
  try{await tick();assert.equal(player.state.currentTrack.waveform,undefined);}
  finally{off();player.destroy();}
});

test('resolved artwork changes notify views without reloading an unchanged audio source',()=>{
  const {player,media,setBase}=fixture();
  const playlist=new Playlist([{id:'a',src:'https://example.test/voice.wav',artwork:'cover.png'}]);
  try{
    player.setPlaylist(playlist);
    const loads=media.loads,track=player.state.currentTrack,seen=[];
    assert.equal(player.state.currentArtwork,'https://example.test/one/cover.png');
    const off=player.subscribe(state=>seen.push(state.currentArtwork));
    setBase('https://example.test/two/');player.setPlaylist(playlist);
    assert.equal(player.state.currentTrack,track);
    assert.equal(player.state.currentArtwork,'https://example.test/two/cover.png');
    assert.equal(media.loads,loads);
    assert.deepEqual(seen,['https://example.test/two/cover.png']);
    player.setPlaylist(playlist.withUpdatedTrack({...track,artwork:undefined}));
    assert.equal(player.state.currentArtwork,null);assert.equal(media.loads,loads);
    off();
  }finally{player.destroy();}
  assert.equal(player.state.currentArtwork,null);
});

test('queued analysis starts with the latest track metadata and reports the same input on failure', async () => {
  const { player } = fixture();
  const inputs = [];
  const off = bindAudioWaveforms(player, {
    load(track) {
      inputs.push(track);
      throw new Error('unavailable');
    },
    onError(_, track) { inputs.push(track); }
  });
  try {
    player.setPlaylist(player.state.playlist.withUpdatedTrack({ ...player.state.currentTrack, title: 'Updated' }));
    const current = player.state.currentTrack;
    await tick();
    assert.deepEqual(inputs, [current, current]);
  } finally { off(); player.destroy(); }
});
