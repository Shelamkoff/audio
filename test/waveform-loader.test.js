import { test } from 'node:test';
import { settleFixture } from '../scripts/media-fixture.mjs';
import assert from 'node:assert/strict';
import { AudioPlayer } from '../src/player.js';
import { Playlist, loadAudioWaveform, bindAudioWaveforms } from '../src/index.js';

// These tests isolate the original admission, stream and cancellation
// machinery. Deadline behavior has separate deterministic timer tests.
function loadWithoutDeadline(source,options={}){
  if(!options||typeof options!=='object'||Array.isArray(options))return loadAudioWaveform(source,options);
  return loadAudioWaveform(source,{timeoutMs:null,...options});
}

const tick = () => new Promise(resolve => setImmediate(resolve));
const defer = () => { let resolve, reject; const promise = new Promise((ok, fail) => {resolve=ok;reject=fail;}); return {promise,resolve,reject}; };
class Media extends EventTarget {
  src=''; paused=true; readyState=0; duration=NaN; currentTime=0; ended=false; seeking=false;
  volume=1; muted=false; playbackRate=1; defaultPlaybackRate=1; error=null;
  buffered={length:0}; seekable={length:0}; loads=0;
  pause() { this.paused=true; }
  load() { this.loads++; }
  removeAttribute() { this.src=''; }
}
const track = (id, fields={}) => ({id,src:'/'+id+'.wav',...fields});
function setup(tracks=[track('a'),track('b')]) {
  const media=new Media();
  return {media,player:new AudioPlayer(media,()=> 'https://example.test/',{playlist:new Playlist(tracks)})};
}

test('binding analyzes only the selected track; edits preserve playback source and current metadata', async () => {
  const {player,media}=setup(); const job=defer(); const calls=[];
  const dispose=bindAudioWaveforms(player,{load:(t,signal)=>{calls.push([t.id,signal]);return job.promise;}});
  await tick(); assert.equal(calls.length,1); assert.equal(calls[0][0],'a');
  player.setVolume(.5); const loads=media.loads;
  player.setPlaylist(player.state.playlist.withUpdatedTrack(track('a',{title:'Renamed'})));
  await tick(); assert.equal(calls.length,1);
  job.resolve([.1,.9]); await tick();
  assert.deepEqual(player.state.currentTrack.waveform,[.1,.9]);
  assert.equal(player.state.currentTrack.title,'Renamed');
  assert.equal(media.loads,loads); assert.equal(player.state.playlist.get('b').waveform,undefined);
  dispose(); player.destroy();
});
for(const initial of ['failed','pending']){
  test('reentrant deselection and reselection invalidates a '+initial+' waveform job',async()=>{
    const {player}=setup(),jobs=[],errors=[];
    const off=player.subscribe(state=>{if(state.currentTrack?.id==='b')player.select('a');});
    const dispose=bindAudioWaveforms(player,{
      load(track,signal){
        const job=defer();jobs.push({...job,id:track.id,signal});
        if(initial==='failed'&&jobs.length===1)return Promise.reject(Error('temporarily unavailable'));
        return job.promise;
      },
      onError(error){errors.push(error);}
    });
    try {
      await tick();
      player.setVolume(.5);await tick();
      assert.equal(jobs.length,1,'ordinary updates must not retry the same occurrence');
      player.select('b');await tick();
      assert.deepEqual(jobs.map(job=>job.id),['a','a'],'retry A without starting superseded B');
      assert.equal(jobs[0].signal.aborted,initial==='pending');
      jobs[0].resolve([.1]);await tick();
      assert.equal(player.state.currentTrack.waveform,undefined);
      jobs[1].resolve([.8]);await tick();
      assert.equal(player.state.currentTrack.id,'a');
      assert.deepEqual(player.state.currentTrack.waveform,[.8]);
      assert.equal(errors.length,initial==='failed'?1:0);
    }finally{dispose();off();player.destroy();}
  });
}
test('binding aborts replaced tracks and ignores late results, including same ID with new source', async () => {
  const {player}=setup(); const jobs=[];
  const dispose=bindAudioWaveforms(player,{load:(t,signal)=>{const job=defer();jobs.push({...job,t,signal});return job.promise;}});
  await tick(); player.select('b'); await tick();
  assert.equal(jobs[0].signal.aborted,true);
  player.setPlaylist(new Playlist([track('b',{src:'/replacement.wav'})])); await tick();
  assert.equal(jobs[1].signal.aborted,true);
  jobs[0].resolve([.1]); jobs[1].resolve([.2]); await tick();
  assert.equal(player.state.currentTrack.waveform,undefined);
  jobs[2].resolve([.8]); await tick(); assert.deepEqual(player.state.currentTrack.waveform,[.8]);
  dispose(); player.destroy();
});
test('host-supplied waveform wins and disposal cancels queued or in-flight work', async () => {
  const {player}=setup(); const job=defer(); let signal;
  const dispose=bindAudioWaveforms(player,{load:(t,s)=>{signal=s;return job.promise;}});
  await tick(); player.setPlaylist(player.state.playlist.withUpdatedTrack(track('a',{waveform:[.7]})));
  assert.equal(signal.aborted,true); job.resolve([.1]); await tick();
  assert.deepEqual(player.state.currentTrack.waveform,[.7]);
  dispose(); dispose(); player.destroy();
  const second=setup().player; let called=false;
  const unbind=bindAudioWaveforms(second,{load:()=>{called=true;return [.1];}});
  unbind(); await tick(); assert.equal(called,false); second.destroy();
});
test('provider failures and invalid results are reported once per selection without disturbing player', async () => {
  const {player}=setup(); const errors=[]; let attempts=0;
  const dispose=bindAudioWaveforms(player,{load:()=>{attempts++;if(attempts===1)throw Error('load failed');return [2];},onError:(e,t)=>{errors.push([e,t.id]);throw Error('observer');}});
  await tick(); player.setVolume(.4); await tick();
  assert.equal(attempts,1); assert.equal(errors.length,1); assert.equal(player.state.error,null);
  player.select('b'); await tick(); assert.equal(attempts,2); assert.equal(errors.length,2);
  assert.equal(player.state.currentTrack.waveform,undefined);
  dispose(); player.destroy();
});
test('destroying player aborts analysis; existing peaks and null results are not retried', async () => {
  const {player}=setup([track('a',{waveform:[1]}),track('b'),track('c')]);const jobs=[];
  const dispose=bindAudioWaveforms(player,{load:(t,signal)=>{const job=defer();jobs.push({...job,signal});return job.promise;}});
  await tick(); assert.equal(jobs.length,0);player.select('b');await tick();
  jobs[0].resolve(null);await tick();player.setMuted(true);await tick();assert.equal(jobs.length,1);
  player.select('c');await tick();player.destroy();assert.equal(jobs[1].signal.aborted,true);
  jobs[1].reject(Error('late'));await tick();dispose();assert.equal(player.state.status,'destroyed');
});
test('loader validates limits and aborted signals before accessing browser decoder', async () => {
  for(const options of [{bins:0},{maxBytes:0},{maxDuration:Infinity},{maxSamples:0},null,[]]) {
    await assert.rejects(loadWithoutDeadline(new Blob(['x']),options),TypeError);
  }
  const abort=new AbortController();abort.abort();
  await assert.rejects(loadWithoutDeadline(new Blob(['x']),{signal:abort.signal}),{name:'AbortError'});
  await assert.rejects(loadWithoutDeadline(new Blob(['xx']),{maxBytes:1}),RangeError);
  await assert.rejects(loadWithoutDeadline(new Blob(['x'])),{name:'NotSupportedError'});
});

test('aborting during native decode rejects promptly and consumes a later decoder rejection', async () => {
  const previous=globalThis.OfflineAudioContext; const started=defer(), decoding=defer();
  globalThis.OfflineAudioContext=class { decodeAudioData(){started.resolve();return decoding.promise;} };
  try {
    const controller=new AbortController();
    const pending=loadWithoutDeadline(new Blob(['encoded']),{signal:controller.signal});
    await started.promise;controller.abort();
    await assert.rejects(pending,{name:'AbortError'});
    decoding.reject(Error('native decode finished after abort'));await tick();
  } finally { if(previous===undefined)delete globalThis.OfflineAudioContext;else globalThis.OfflineAudioContext=previous; }
});

test('settled waveform providers are not aborted after success, failure or opt-out', async () => {
  for (const outcome of ['success','failure','skip']) {
    const {player}=setup();
    const signals=[]; const errors=[]; let aborted=0;
    const dispose=bindAudioWaveforms(player,{
      load:(t,signal)=>{
        signals.push(signal);signal.addEventListener('abort',()=>{aborted++;},{once:true});
        if(t.id==='b')return new Promise(()=>{});
        if(outcome==='failure')throw Error('analysis failed');
        return outcome==='success'?[.5]:null;
      },
      onError:error=>errors.push(error)
    });
    await tick();
    assert.equal(signals.length,1);
    assert.equal(signals[0].aborted,false,outcome);
    assert.equal(errors.length,outcome==='failure'?1:0);
    player.select('b');await tick();
    assert.equal(signals.length,2);
    assert.equal(aborted,0,outcome);
    dispose();dispose();
    assert.equal(signals[1].aborted,true);
    assert.equal(aborted,1);
    player.destroy();
  }
});

test('native Blob size cannot be hidden by an own property', async () => {
  const blob=new Blob(['xxxx']);
  Object.defineProperty(blob,'size',{value:1});
  await assert.rejects(loadWithoutDeadline(blob,{maxBytes:1}),RangeError);
});

test('waveform normalization cannot overwrite a reentrant playlist update', async () => {
  const {player}=setup();
  const peaks=[.5];
  Object.defineProperty(peaks,0,{get(){
    player.setPlaylist(new Playlist([track('b',{title:'Replacement'})]));
    return .5;
  }});
  const errors=[];
  const dispose=bindAudioWaveforms(player,{load:t=>t.id==='a'?peaks:null,onError:e=>errors.push(e)});
  try {
    await tick();
    assert.equal(player.state.currentTrack.id,'b');
    assert.equal(player.state.playlist.length,1);
    assert.equal(player.state.currentTrack.title,'Replacement');
    assert.equal(player.state.currentTrack.waveform,undefined);
    assert.equal(errors.length,0);
  } finally { dispose(); player.destroy(); }
});

test('waveform normalization preserves metadata edited synchronously by the provider result', async () => {
  const {player}=setup();
  const peaks=[.5];
  Object.defineProperty(peaks,0,{get(){
    player.setPlaylist(player.state.playlist.withUpdatedTrack(track('a',{title:'Edited'})));
    return .5;
  }});
  const dispose=bindAudioWaveforms(player,{load:()=>peaks});
  try {
    await tick();
    assert.equal(player.state.currentTrack.title,'Edited');
    assert.deepEqual(player.state.currentTrack.waveform,[.5]);
  } finally { dispose(); player.destroy(); }
});

test('invalid binding options and waveform limits fail before starting work', async () => {
  const {player}=setup();
  for(const options of [null,{}, {load:null},{load:()=>null,onError:1}])assert.throws(()=>bindAudioWaveforms(player,options),TypeError);
  for(const options of [{bins:513},{bins:1.5},{maxBytes:'16'},{maxSamples:NaN},{maxDuration:0}])await assert.rejects(loadWithoutDeadline(new Blob(['x']),options),TypeError);
  await assert.rejects(loadWithoutDeadline({},{}),TypeError);
  player.destroy();
});

test('synchronous disposal from a provider abort listener prevents replacement work',async()=>{
  const {player}=setup();const calls=[];let dispose=()=>{};
  dispose=bindAudioWaveforms(player,{load:(t,signal)=>{
    calls.push(t.id);signal.addEventListener('abort',()=>dispose(),{once:true});return new Promise(()=>{});
  }});
  try {
    await tick();player.select('b');await tick();
    assert.deepEqual(calls,['a']);
    assert.equal(player.state.currentTrack.id,'b');
    assert.equal(player.state.currentTrack.waveform,undefined);
  }finally{dispose();player.destroy();}
});

test('provider abort listener may supersede the replacement with another selection', async()=>{
  const {player}=setup([track('a'),track('b'),track('c')]);
  const jobs=[];
  const NativeAbort=globalThis.AbortController;
  let allocations=0;
  globalThis.AbortController=class extends NativeAbort{constructor(){super();allocations++;}};
  const dispose=bindAudioWaveforms(player,{load:(t,signal)=>{
    const job=defer();jobs.push({...job,id:t.id,signal});
    if(t.id==='a')signal.addEventListener('abort',()=>player.select('c'),{once:true});
    return job.promise;
  }});
  try{
    await tick();player.select('b');await tick();
    assert.deepEqual(jobs.map(j=>j.id),['a','c']);
    assert.equal(allocations,2,'a superseded replacement must not allocate a job');
    assert.equal(jobs[0].signal.aborted,true);
    assert.equal(jobs[1].signal.aborted,false);
    jobs[0].resolve([.1]);jobs[1].resolve([.8]);await tick();
    assert.equal(player.state.currentTrack.id,'c');
    assert.deepEqual(player.state.currentTrack.waveform,[.8]);
  }finally{globalThis.AbortController=NativeAbort;dispose();player.destroy();}
});

test('abort callback can supply peaks or change the selected source before new work starts',async()=>{
  for(const mode of ['peaks','source','destroy']){
    const {player}=setup();
    const calls=[];const first=defer();
    const dispose=bindAudioWaveforms(player,{load:(t,signal,source)=>{
      calls.push([t.id,source]);
      if(t.id==='a'){
        signal.addEventListener('abort',()=>{
          if(mode==='destroy')player.destroy();
          else {
            player.setPlaylist(player.state.playlist.withUpdatedTrack(track('b',
              mode==='peaks'?{waveform:[.7]}:{src:'/new-b.wav'})));
            // A changed active URL intentionally selects the first occurrence.
            // Choose the updated occurrence explicitly within this callback.
            if(mode==='source')player.select('b');
          }
        },{once:true});
        return first.promise;
      }
      return [.9];
    }});
    try{
      await tick();player.select('b');await tick();
      if(mode==='destroy'){
        assert.equal(player.state.status,'destroyed');
        assert.equal(calls.length,1);
      }else if(mode==='peaks'){
        assert.equal(calls.length,1);
        assert.deepEqual(player.state.currentTrack.waveform,[.7]);
      }else{
        assert.deepEqual(calls,[['a','https://example.test/a.wav'],['b','https://example.test/new-b.wav']]);
        assert.deepEqual(player.state.currentTrack.waveform,[.9]);
      }
      first.resolve([.1]);await tick();
    }finally{dispose();player.destroy();}
  }
});

test('queued fetch, Blob read and decode failures preserve the authoritative abort reason',async()=>{
  for(const stage of ['fetch','blob','decode']){
    for(const cancel of [true,false]){
      const previousFetch=globalThis.fetch,previousDecoder=globalThis.OfflineAudioContext;
      const previousRead=Blob.prototype.arrayBuffer;
      const operation=defer(),started=defer();
      const native=()=>{started.resolve();return operation.promise;};
      const abort=new AbortController();
      const nativeError=new TypeError('native '+stage+' failed');
      const reason=new Error('caller canceled '+stage);
      try{
        globalThis.fetch=stage==='fetch'?native:async()=>{throw Error('unexpected fetch');};
        Blob.prototype.arrayBuffer=stage==='blob'?native:previousRead;
        globalThis.OfflineAudioContext=class{
          decodeAudioData(){
            assert.equal(stage,'decode');
            return native();
          }
        };
        const pending=loadWithoutDeadline(stage==='fetch'?'https://example.test/voice.wav':new Blob(['encoded']),{signal:abort.signal});
        const rejected=assert.rejects(pending,error=>error===(cancel?reason:nativeError),stage+' cancellation='+cancel);
        await settleFixture(started.promise);
        // The native rejection wins the wrapper's first reaction, but the
        // signal becomes aborted before the public async continuation.
        operation.reject(nativeError);
        if(cancel)queueMicrotask(()=>abort.abort(reason));
        await rejected;
        assert.equal(abort.signal.aborted,cancel);
      }finally{
        globalThis.fetch=previousFetch;
        Blob.prototype.arrayBuffer=previousRead;
        if(previousDecoder===undefined)delete globalThis.OfflineAudioContext;
        else globalThis.OfflineAudioContext=previousDecoder;
      }
    }
  }
});

async function verifyAbortDelivery(legacy){
  const originalAny=AbortSignal.any;
  if(legacy)AbortSignal.any=undefined;
  try {
  for(const stage of ['fetch','blob','decode']){
    const previousFetch=globalThis.fetch,previousDecoder=globalThis.OfflineAudioContext;
    const previousRead=Blob.prototype.arrayBuffer;
    const operation=defer(),started=defer(),abort=new AbortController();
    const reason=new Error('real cancellation of '+stage);
    if(!legacy)abort.signal.addEventListener('abort',event=>event.stopImmediatePropagation());
    let called=false;
    const native=()=>{called=true;started.resolve();return operation.promise;};
    let outcome,observed;
    try{
      globalThis.fetch=stage==='fetch'?native:previousFetch;
      Blob.prototype.arrayBuffer=stage==='blob'?native:previousRead;
      globalThis.OfflineAudioContext=class{decodeAudioData(){assert.equal(stage,'decode');return native();}};
      const request=loadWithoutDeadline(stage==='fetch'?'https://example.test/a.wav':new Blob(['encoded']),{signal:abort.signal});
      observed=request.then(value=>{outcome={value};},error=>{outcome={error};});
      await settleFixture(started.promise);
      abort.signal.dispatchEvent(new Event('abort'));
      await tick();
      assert.equal(abort.signal.aborted,false);
      assert.equal(outcome,undefined,stage+' synthetic event must not settle');
      abort.abort(reason);
      await tick();
      assert.equal(outcome?.error,reason,stage+' real cancellation must still settle');
    }finally{
      abort.abort(reason);if(called)operation.reject(Error('late native failure'));
      await observed;await tick();
      globalThis.fetch=previousFetch;
      Blob.prototype.arrayBuffer=previousRead;
      if(previousDecoder===undefined)delete globalThis.OfflineAudioContext;
      else globalThis.OfflineAudioContext=previousDecoder;
    }
  }
  }finally{AbortSignal.any=originalAny;}
}
test('legacy signal observation ignores synthetic abort without consuming the actual listener',()=>verifyAbortDelivery(true));
test('native signal dependencies cancel fetch, Blob read and decode despite blocked abort delivery',()=>verifyAbortDelivery(false));

// A broken mutant must fail an assertion, not leave the test process waiting
// for a fake timer or a pending native promise.
async function deadlineOutcome(request){
  let done=false,outcome;
  request.then(value=>{done=true;outcome=value;},error=>{done=true;outcome={error};});
  for(let i=0;i<100&&!done;i++)await tick();
  assert.ok(done,'deadline request did not settle');return outcome;
}

test('waveform deadlines cover pending fetch, queue and native decode without releasing a live decoder slot',async()=>{
  const originalTimeout=globalThis.setTimeout,originalClear=globalThis.clearTimeout;
  const previousFetch=globalThis.fetch,previousDecoder=globalThis.OfflineAudioContext;
  const timers=new Map(),jobs=[],fetches=[];
  let id=0;
  try{
    globalThis.setTimeout=(callback,delay)=>{timers.set(++id,{callback,delay});return id;};
    globalThis.clearTimeout=key=>timers.delete(key);
    globalThis.OfflineAudioContext=class{
      decodeAudioData(){const job=defer();jobs.push(job);return job.promise;}
    };
    globalThis.fetch=(_url,{signal})=>{const job=defer();fetches.push({...job,signal});return job.promise;};
    const observe=request=>request.then(value=>({value}),error=>({error}));
    const expire=key=>{assert.ok(timers.has(key),'expected deadline timer');timers.get(key).callback();};
    const first=observe(loadAudioWaveform('https://example.test/a.wav'));
    assert.equal(timers.get(1)?.delay,60_000);
    assert.equal(fetches.length,1);
    expire(1);
    assert.equal((await deadlineOutcome(first)).error.name,'TimeoutError');
    assert.equal(fetches[0].signal.aborted,true);
    fetches[0].reject(Error('late network failure'));await tick();
    assert.equal(timers.size,0);

    const blob=new Blob(['encoded']);
    const a=observe(loadAudioWaveform(blob,{timeoutMs:100}));
    const b=observe(loadAudioWaveform(blob,{timeoutMs:200}));
    const queued=observe(loadAudioWaveform(blob,{timeoutMs:300}));
    for(let i=0;i<100&&jobs.length<2;i++)await tick();
    assert.equal(jobs.length,2);
    expire(4);
    assert.equal((await deadlineOutcome(queued)).error.name,'TimeoutError');
    expire(2);
    assert.equal((await deadlineOutcome(a)).error.name,'TimeoutError');
    const next=observe(loadAudioWaveform(blob,{timeoutMs:400}));
    await tick();assert.equal(jobs.length,2);
    jobs[0].reject(Error('obsolete decoder'));await tick();
    for(let i=0;i<100&&jobs.length<3;i++)await tick();
    assert.equal(jobs.length,3);
    const audio={duration:1,length:1,numberOfChannels:1,getChannelData:()=>Float32Array.of(.5)};
    jobs[1].resolve(audio);jobs[2].resolve(audio);
    assert.deepEqual((await deadlineOutcome(b)).value,[.5]);assert.deepEqual((await deadlineOutcome(next)).value,[.5]);
    assert.equal(timers.size,0);
  }finally{
    for(const job of [...jobs,...fetches])job.reject(Error('test cleanup'));
    for(const timer of [...timers.values()])timer.callback();
    globalThis.setTimeout=originalTimeout;globalThis.clearTimeout=originalClear;
    globalThis.fetch=previousFetch;
    if(previousDecoder===undefined)delete globalThis.OfflineAudioContext;else globalThis.OfflineAudioContext=previousDecoder;
    await tick();
  }
});

test('deadline validation, caller abort reason and explicit opt-out',async()=>{
  const previousFetch=globalThis.fetch,previousDecoder=globalThis.OfflineAudioContext;
  const originalTimeout=globalThis.setTimeout,originalClear=globalThis.clearTimeout;
  const timers=new Map();let id=0,signal;
  const operation=defer(),second=defer(),caller=new AbortController(),optOut=new AbortController(),reason=Error('caller cancellation');
  void operation.promise.catch(()=>{});void second.promise.catch(()=>{});
  try{
    for(const timeoutMs of [0,-1,1.5,NaN,Infinity,2_147_483_648,'60'])await assert.rejects(loadAudioWaveform('https://example.test/a.wav',{timeoutMs}),TypeError);
    globalThis.setTimeout=(callback,delay)=>{timers.set(++id,{callback,delay});return id;};
    globalThis.clearTimeout=key=>timers.delete(key);
    globalThis.OfflineAudioContext=class{};
    globalThis.fetch=(_url,options)=>{signal=options.signal;return operation.promise;};
    const first=loadAudioWaveform('https://example.test/a.wav',{timeoutMs:250,signal:caller.signal});
    const rejected=first.then(value=>({value}),error=>({error}));
    assert.equal(timers.get(1)?.delay,250);
    caller.signal.dispatchEvent(new Event('abort'));assert.equal(signal.aborted,false);
    caller.abort(reason);assert.equal((await deadlineOutcome(rejected)).error,reason);
    assert.equal(signal.reason,reason);assert.equal(timers.size,0);
    operation.reject(Error('late failure'));await tick();
    globalThis.fetch=(_url,options)=>{assert.equal(options.signal,optOut.signal);return second.promise;};
    const pending=loadAudioWaveform('https://example.test/a.wav',{timeoutMs:null,signal:optOut.signal});
    const canceled=pending.then(value=>({value}),error=>({error}));
    assert.equal(timers.size,0);optOut.abort();assert.equal((await deadlineOutcome(canceled)).error.name,'AbortError');
    second.reject(Error('late failure'));await tick();
  }finally{
    caller.abort();optOut.abort();operation.reject(Error('test cleanup'));second.reject(Error('test cleanup'));
    for(const timer of timers.values())timer.callback();
    globalThis.setTimeout=originalTimeout;globalThis.clearTimeout=originalClear;globalThis.fetch=previousFetch;
    if(previousDecoder===undefined)delete globalThis.OfflineAudioContext;else globalThis.OfflineAudioContext=previousDecoder;
  }
});

test('only one live waveform binding per player, and disposal releases exclusive ownership',async()=>{
  const {player}=setup(),other=setup().player;
  const first=defer();let starts=0,aborts=0;
  let off=()=>{},replacement=()=>{},otherOff=()=>{};
  try{
    off=bindAudioWaveforms(player,{load:(_track,signal)=>{
      starts++;
      signal.addEventListener('abort',()=>{aborts++;},{once:true});
      return first.promise;
    }});
    assert.throws(()=>bindAudioWaveforms(player,{load:()=>{assert.fail('duplicate provider ran');}}),{name:'InvalidStateError'});
    otherOff=bindAudioWaveforms(other,{load:()=>[.25]});
    await tick();
    assert.equal(starts,1);assert.deepEqual(other.state.currentTrack.waveform,[.25]);
    off();off();assert.equal(aborts,1);
    assert.doesNotThrow(()=>{replacement=bindAudioWaveforms(player,{load:()=>[.75]});},'disposal must allow rebind');
    // A stale disposal handle cannot release a newer binding.
    off();assert.throws(()=>bindAudioWaveforms(player,{load:()=>null}),{name:'InvalidStateError'});
    first.resolve([.1]);await tick();
    assert.deepEqual(player.state.currentTrack.waveform,[.75]);
    player.destroy();
    assert.throws(()=>bindAudioWaveforms(player,{load:()=>null}),{name:'InvalidStateError'});
  }finally{first.resolve(null);off();replacement();otherOff();player.destroy();other.destroy();}
});

test('exclusive waveform ownership is released before provider abort reentrancy and failed subscription',async()=>{
  const {player}=setup();let replacement=()=>{},old=()=>{},attempts=0,rebindError;
  const pending=defer(),baseSubscribe=player.subscribe.bind(player);
  try{
    player.subscribe=()=>{throw Error('subscription failed');};
    assert.throws(()=>bindAudioWaveforms(player,{load:()=>null}),/subscription failed/);
    player.subscribe=baseSubscribe;
    assert.doesNotThrow(()=>{old=bindAudioWaveforms(player,{load:(_track,signal)=>{
      attempts++;
      signal.addEventListener('abort',()=>{
        try{replacement=bindAudioWaveforms(player,{load:()=>[.6]});}catch(error){rebindError=error;}
      },{once:true});
      return pending.promise;
    }});},'failed subscription must release ownership');
    await tick();assert.equal(attempts,1);
    old();await tick();
    assert.equal(rebindError,undefined);
    assert.deepEqual(player.state.currentTrack.waveform,[.6]);
    assert.throws(()=>bindAudioWaveforms(player,{load:()=>null}),{name:'InvalidStateError'});
  }finally{player.subscribe=baseSubscribe;pending.resolve(null);old();replacement();player.destroy();}
});

test('cancellation wins at the public waveform settlement boundary after a successful or failed scan',async()=>{
  const previousDecoder=globalThis.OfflineAudioContext;
  try{
    for(const timeoutMs of [null,1000])for(const delay of [1,2])for(const failure of [false,true]){
      const controller=new AbortController(),reason=Error('canceled at public settlement'),nativeError=Error('native scan failed');
      globalThis.OfflineAudioContext=class{
        decodeAudioData(){
          return Promise.resolve({duration:1,length:3,numberOfChannels:1,getChannelData(){
            // The first task can run before the inner reader settles, the
            // second between its settlement and the public continuation.
            const abort=()=>controller.abort(reason);
            if(delay===1)queueMicrotask(abort);else queueMicrotask(()=>queueMicrotask(abort));
            if(failure)throw nativeError;
            return Float32Array.of(.25,.5,.75);
          }});
        }
      };
      await assert.rejects(settleFixture(loadAudioWaveform(new Blob(['encoded']),{signal:controller.signal,timeoutMs})),error=>error===reason,
        'cancellation must win, timeout='+timeoutMs+', delay='+delay+', failure='+failure);
      assert.equal(controller.signal.aborted,true);
    }
    const nativeError=Error('uncanceled native scan failure');
    globalThis.OfflineAudioContext=class{
      decodeAudioData(){return Promise.resolve({duration:1,length:1,numberOfChannels:1,getChannelData(){throw nativeError;}});}
    };
    for(const timeoutMs of [null,1000])await assert.rejects(settleFixture(loadAudioWaveform(new Blob(['encoded']),{timeoutMs})),error=>error===nativeError);
    globalThis.OfflineAudioContext=class{
      decodeAudioData(){return Promise.resolve({duration:1,length:1,numberOfChannels:1,getChannelData:()=>Float32Array.of(.5)});}
    };
    for(const timeoutMs of [null,1000])assert.deepEqual(await settleFixture(loadAudioWaveform(new Blob(['encoded']),{timeoutMs})),[.5]);
  }finally{
    if(previousDecoder===undefined)delete globalThis.OfflineAudioContext;else globalThis.OfflineAudioContext=previousDecoder;
  }
});

test('legacy blocked abort delivery cannot publish a result or replace the caller cancellation reason',async()=>{
  const originalAny=AbortSignal.any,previousDecoder=globalThis.OfflineAudioContext;
  AbortSignal.any=undefined;
  try{
    for(const failure of [false,true]){
      const controller=new AbortController(),reason=Error('blocked caller abort');
      controller.signal.addEventListener('abort',event=>event.stopImmediatePropagation());
      const operation=defer(),started=defer();
      let called=false;
      const nativeError=Error('superseded decoder failure');
      globalThis.OfflineAudioContext=class{
        decodeAudioData(){called=true;started.resolve();return operation.promise;}
      };
      const request=loadAudioWaveform(new Blob(['encoded']),{signal:controller.signal,timeoutMs:1000})
        .then(value=>({value}),error=>({error}));
      try{
        await settleFixture(started.promise);
        controller.abort(reason);
        if(failure)operation.reject(nativeError);
        else operation.resolve({duration:1,length:1,numberOfChannels:1,getChannelData:()=>Float32Array.of(.5)});
        const result=await deadlineOutcome(request);
        assert.equal(result.error,reason,'blocked abort must win after decoder settlement, failure='+failure);
      }finally{
        if(called)operation.reject(nativeError);
        await settleFixture(request);
      }
    }
  }finally{
    AbortSignal.any=originalAny;
    if(previousDecoder===undefined)delete globalThis.OfflineAudioContext;else globalThis.OfflineAudioContext=previousDecoder;
  }
});

test('legacy deadline preserves an earlier blocked caller abort and an earlier delivered timeout',async()=>{
  const originalAny=AbortSignal.any,previousDecoder=globalThis.OfflineAudioContext,previousFetch=globalThis.fetch;
  const previousTimeout=globalThis.setTimeout,previousClear=globalThis.clearTimeout;
  AbortSignal.any=undefined;
  try{
    for(const abortFirst of [true,false]){
      const timers=new Map();let id=0,effective;
      globalThis.setTimeout=(callback,delay)=>{timers.set(++id,{callback,delay});return id;};
      globalThis.clearTimeout=key=>timers.delete(key);
      const controller=new AbortController(),reason=Error('blocked caller abort before deadline');
      controller.signal.addEventListener('abort',event=>event.stopImmediatePropagation());
      const operation=defer();
      globalThis.OfflineAudioContext=class{};
      globalThis.fetch=(_url,{signal})=>{effective=signal;return operation.promise;};
      const request=loadAudioWaveform('https://example.test/a.wav',{signal:controller.signal,timeoutMs:200})
        .then(value=>({value}),error=>({error}));
      try{
        assert.equal(timers.get(1)?.delay,200);
        assert.ok(effective);
        if(abortFirst)controller.abort(reason);
        timers.get(1).callback();
        if(!abortFirst)controller.abort(reason);
        const outcome=await deadlineOutcome(request);
        assert.equal(effective.aborted,true);
        if(abortFirst){
          assert.equal(effective.reason,reason);
          assert.equal(outcome.error,reason);
        }else{
          assert.equal(effective.reason.name,'TimeoutError');
          assert.equal(outcome.error,effective.reason);
        }
        assert.equal(timers.size,0);
      }finally{
        controller.abort(reason);
        if(effective)operation.reject(Error('late network failure'));
        for(const timer of [...timers.values()])timer.callback();
        await request;await tick();
      }
    }
  }finally{
    AbortSignal.any=originalAny;globalThis.fetch=previousFetch;
    globalThis.setTimeout=previousTimeout;globalThis.clearTimeout=previousClear;
    if(previousDecoder===undefined)delete globalThis.OfflineAudioContext;else globalThis.OfflineAudioContext=previousDecoder;
  }
});

test('waveform options preserve inherited and nonenumerable safety limits and strict analysis mode',async()=>{
  const previousDecoder=globalThis.OfflineAudioContext;
  let decodes=0;
  globalThis.OfflineAudioContext=class{
    decodeAudioData(){
      decodes++;
      return Promise.resolve({duration:1,length:3,numberOfChannels:1,getChannelData:()=>Float32Array.of(.25,.5,.75)});
    }
  };
  try{
    const source=new Blob(['encoded']);
    for(const shape of ['inherited','nonenumerable']){
      const options=(key,value)=>shape==='inherited'
        ?Object.assign(Object.create({[key]:value}),{timeoutMs:null})
        :Object.defineProperty({timeoutMs:null},key,{value});
      let before=decodes;
      await assert.rejects(settleFixture(loadAudioWaveform(source,options('maxBytes',1))),RangeError);
      await assert.rejects(settleFixture(loadAudioWaveform(source,options('mode','pcm-wav'))),{name:'EncodingError'});
      await assert.rejects(loadAudioWaveform(source,options('mode','invalid')),TypeError);
      assert.equal(decodes,before,'limits and strict mode must not enter the native decoder');
      await assert.rejects(settleFixture(loadAudioWaveform(source,options('maxDuration',.5))),RangeError);
      await assert.rejects(settleFixture(loadAudioWaveform(source,options('maxSamples',2))),RangeError);
      assert.deepEqual(await settleFixture(loadAudioWaveform(source,options('bins',1))),[.75]);
      assert.equal(decodes,before+3);
    }
    const accessed=[];
    const settings=Object.create({get bins(){accessed.push('bins');return 2;}});
    Object.defineProperties(settings,{
      timeoutMs:{value:null},
      maxBytes:{get(){accessed.push('maxBytes');return source.size;}},
      unrelated:{enumerable:true,get(){assert.fail('an unrelated option must not be evaluated');}}
    });
    assert.deepEqual(await settleFixture(loadAudioWaveform(source,settings)),[.25,.75]);
    assert.deepEqual(accessed,['bins','maxBytes'],'each documented accessor is read once');
  }finally{
    if(previousDecoder===undefined)delete globalThis.OfflineAudioContext;else globalThis.OfflineAudioContext=previousDecoder;
  }
});

test('waveform binding captures and validates each callback exactly once',async()=>{
  for(const outcome of ['success','failure']){
    const {player}=setup();
    let loadReads=0,errorReads=0,loads=0,reports=0;
    const failure=Error('provider failed');
    const options=Object.create({
      get load(){
        loadReads++;
        return loadReads===1?()=>{
          loads++;
          if(outcome==='failure')throw failure;
          return [.75];
        }:null;
      },
      get onError(){
        errorReads++;
        return errorReads===1?(error,track)=>{
          reports++;
          assert.equal(error,failure);
          assert.equal(track.id,'a');
        }:undefined;
      }
    });
    let dispose=()=>{};
    try{
      dispose=bindAudioWaveforms(player,options);
      await tick();
      assert.equal(loadReads,1);
      assert.equal(errorReads,1);
      assert.equal(loads,1);
      assert.equal(reports,outcome==='failure'?1:0);
      assert.deepEqual(player.state.currentTrack.waveform,outcome==='success'?[.75]:undefined);
      player.setVolume(.5);await tick();
      assert.equal(loadReads,1);assert.equal(errorReads,1);
      assert.equal(loads,1);
    }finally{dispose();player.destroy();}
  }
});

test('invalid binding option shapes and callback getters do not claim controller ownership',async()=>{
  const {player}=setup();
  let called=0;
  const callback=()=>{called++;return [.25];};
  const array=Object.assign([],{load:callback});
  const fn=Object.assign(()=>{},{load:callback});
  const error=Error('callback getter failed');
  const throwing={get load(){throw error;}};
  for(const options of [array,fn,{load:callback,onError:null}]){
    assert.throws(()=>bindAudioWaveforms(player,options),TypeError);
  }
  assert.throws(()=>bindAudioWaveforms(player,throwing),value=>value===error);
  assert.equal(called,0);
  const dispose=bindAudioWaveforms(player,{load:callback});
  try{await tick();assert.equal(called,1);assert.deepEqual(player.state.currentTrack.waveform,[.25]);}
  finally{dispose();player.destroy();}
});

test('a rejected asynchronous waveform error reporter does not escape or disable the binding', async () => {
  const {player}=setup(),failure=Error('analysis failed'),reports=[];
  const dispose=bindAudioWaveforms(player,{
    load(track){if(track.id==='a')throw failure;return [.25,.75];},
    async onError(error,track){reports.push([error,track.id]);await tick();throw Error('report failed');},
  });
  try {
    await tick();await tick();await tick();
    assert.deepEqual(reports,[[failure,'a']]);
    assert.equal(player.state.error,null);
    player.select('b');await tick();
    assert.deepEqual(player.state.currentTrack.waveform,[.25,.75]);
  } finally {dispose();player.destroy();}
});

test('option callbacks are invoked without a receiver; bound methods retain their owner', async()=>{
  const receiving=[],errors=[];
  const failure=Error('waveform unavailable');
  const listenerFailure=Error('listener failed');
  const media=new Media();
  const player=new AudioPlayer(media,()=> 'https://example.test/',{
    playlist:new Playlist([track('a'),track('b')]),
    onListenerError(error){receiving.push(['listener error',this]);errors.push(error);}
  });
  const off=player.subscribe(()=>{throw listenerFailure;});
  let dispose=bindAudioWaveforms(player,{
    load(track){receiving.push(['load',this]);if(track.id==='a')throw failure;return [.6];},
    onError(error,track){receiving.push(['provider error',this]);errors.push([error,track.id]);}
  });
  try {
    await tick();player.select('b');await tick();
    assert.ok(receiving.some(([kind])=>kind==='load'));
    assert.ok(receiving.some(([kind])=>kind==='provider error'));
    assert.ok(receiving.some(([kind])=>kind==='listener error'));
    assert.ok(receiving.every(([,receiver])=>receiver===undefined));
    assert.deepEqual(errors.filter(Array.isArray),[[failure,'a']]);
    assert.ok(errors.includes(listenerFailure));
    assert.deepEqual(player.state.currentTrack.waveform,[.6]);
    dispose();off();
    player.setPlaylist(new Playlist([track('c'),track('d')]));
    const owner={
      peaks:[.25],reported:[],
      load(track){if(track.id==='c')throw failure;return this.peaks;},
      report(error,track){this.reported.push([error,track.id]);}
    };
    dispose=bindAudioWaveforms(player,{load:owner.load.bind(owner),onError:owner.report.bind(owner)});
    await tick();player.select('d');await tick();
    assert.deepEqual(owner.reported,[[failure,'c']]);
    assert.deepEqual(player.state.currentTrack.waveform,[.25]);
  } finally {dispose();off();player.destroy();}
});
