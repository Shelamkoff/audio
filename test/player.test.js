import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { getEventListeners } from 'node:events';
import assert from 'node:assert/strict';
import { AudioPlayer } from '../src/player.js';
import { createAudioPlayer } from '../src/index.js';
import { Playlist } from '../src/playlist.js';

const list = (...ids) => new Playlist(ids.map(id => ({ id, src: "/" + id + ".wav" })));
const ranges = (...pairs) => ({ length: pairs.length, start: i => pairs[i][0], end: i => pairs[i][1] });
class Media extends EventTarget {
  src = ''; preload = ''; loop = false; paused = true; ended = false; readyState = 0;
  currentTime = 0; duration = NaN; buffered = ranges(); seekable = ranges(); seeking = false;
  volume = 1; muted = false; playbackRate = 1; defaultPlaybackRate = 1; error = null;
  loads = 0; plays = [];
  load() { this.loads++; this.paused = true; this.ended = false; this.currentTime = 0; this.duration = NaN; this.readyState = 0; this.error = null; this.seeking = false; this.seekable = ranges(); this.buffered = ranges(); }
  removeAttribute(name) { if (name === 'src') this.src = ''; }
  pause() { this.paused = true; }
  play() {
    this.paused = false; this.ended = false;
    return new Promise((resolve, reject) => this.plays.push({ resolve, reject }));
  }
  fire(name) { this.dispatchEvent(new Event(name)); }
  ready(duration = 120, seekable = ranges([0, duration])) { this.readyState = 4; this.duration = duration; this.seekable = seekable; this.fire('loadedmetadata'); }
  end() { this.ended = true; this.paused = true; this.fire('ended'); }
}
const setup = (playlist = list('a', 'b', 'c'), options = {}) => {
  const media = new Media();
  const player = new AudioPlayer(media, () => 'https://example.test/', { playlist, ...options });
  return { player, media };
};
const start = async (player, media) => { const p = player.play(); media.plays.at(-1).resolve(); await p; };
const flush = () => Promise.resolve();

test('seekable is never queried before metadata, including on reload and early commands', async () => {
  const media = new Media();
  let current = ranges();
  let earlyReads = 0;
  Object.defineProperty(media, 'seekable', {
    get() { if (this.readyState === 0) earlyReads++; return current; },
    set(value) { current = value; }
  });
  const player = new AudioPlayer(media, () => 'https://example.test/', { playlist: list('a', 'b') });
  for (const id of ['a', 'b']) {
    assert.equal(player.state.currentTrack.id, id);
    media.fire('progress');
    assert.deepEqual(player.state.seekable, []);
    assert.throws(() => player.seek(1), { name: 'InvalidStateError' });
    assert.throws(() => player.beginScrub(), { name: 'InvalidStateError' });
    player.stop();
    media.readyState = 1;
    media.duration = 10;
    media.seekable = ranges([0, 10]);
    media.fire('loadedmetadata');
    assert.deepEqual(player.state.seekable, [{ start: 0, end: 10 }]);
    player.seek(3);
    assert.equal(media.currentTime, 3);
    if (id === 'a') await player.next();
  }
  assert.equal(earlyReads, 0);
  player.destroy();
});

test('native played progress can confirm a stalled resume before play settles at EOF', async () => {
  const { player, media } = setup();
  media.ready(4);
  player.seek(2.5);
  const resumed = player.play();
  media.readyState = 2;
  media.fire('waiting');
  const advance = time => {
    media.currentTime = time;
    media.played = ranges([0, .3], [2.5, time]);
    media.fire('timeupdate');
  };
  advance(2.7);
  assert.equal(player.state.playPending, true);
  advance(3);
  assert.equal(player.state.playPending, false);
  await resumed;
  assert.equal(player.state.status, 'playing');
  assert.equal(player.state.buffering, false);
  player.pause();
  media.plays[0].resolve();
  await flush();
  assert.equal(player.state.status, 'paused');
  player.destroy();
});

test('a seek, a clock jump or an old played range cannot settle a pending command', async () => {
  const { player, media } = setup();
  media.ready(10);
  const pending = player.play();
  media.readyState = 2;
  media.fire('waiting');
  media.played = ranges([0, 3]);
  media.currentTime = 1; media.fire('timeupdate');
  media.currentTime = 2; media.fire('timeupdate');
  assert.equal(player.state.playPending, true);
  media.seeking = true; media.fire('seeking');
  media.played = ranges([0, 4]);
  media.currentTime = 4; media.fire('timeupdate');
  media.seeking = false; media.fire('seeked');
  media.currentTime = 5; media.played = ranges([0, 5]); media.fire('timeupdate');
  assert.equal(player.state.playPending, true);
  media.currentTime = 7; media.played = ranges([0, 5], [6, 7]); media.fire('timeupdate');
  assert.equal(player.state.playPending, true);
  player.pause();
  await assert.rejects(pending, { name: 'AbortError' });
  player.destroy();
});

test('empty and initialized state, no implicit play', async () => {
  const { player, media } = setup(list());
  assert.equal(player.state.status, 'empty');
  assert.equal(player.state.currentIndex, -1);
  await assert.rejects(player.play(), { name: 'InvalidStateError' });
  player.setPlaylist(list('a', 'b'));
  assert.equal(player.state.currentTrack.id, 'a');
  assert.equal(player.state.status, 'loading');
  assert.equal(media.plays.length, 0);
  media.ready();
  assert.equal(player.state.status, 'ready');
  assert.equal(player.state.duration, 120);
});
test('concurrent play coalesces; pause cancels promptly and late completion is ignored', async () => {
  const { player, media } = setup();
  const p = player.play();
  assert.equal(player.play(), p);
  assert.equal(player.state.playPending, true);
  assert.notEqual(player.state.status, 'playing');
  player.pause();
  await assert.rejects(p, { name: 'AbortError' });
  media.plays[0].resolve(); await flush();
  assert.equal(player.state.status, 'paused');
  assert.equal(player.state.playPending, false);
});
test('switch while pending ignores old rejection and does not pause newer play', async () => {
  const { player, media } = setup();
  const a = player.play(); const b = player.play('b');
  await assert.rejects(a, { name: 'AbortError' });
  media.plays[0].reject(new DOMException('old', 'AbortError')); await flush();
  assert.equal(player.state.currentTrack.id, 'b');
  assert.equal(player.state.playPending, true);
  media.plays[1].resolve(); await b;
  assert.equal(player.state.status, 'playing');
  assert.equal(media.paused, false);
  assert.equal(player.state.error, null);
});
test('autoplay rejection stays recoverable and explicit retry plays', async () => {
  const { player, media } = setup(); media.ready();
  const p = player.play(); media.paused = true;
  media.plays[0].reject(new DOMException('blocked', 'NotAllowedError'));
  await assert.rejects(p, { name: 'NotAllowedError' });
  assert.equal(player.state.error.code, 'not-allowed');
  assert.equal(player.state.error.recoverable, true);
  assert.equal(player.state.playPending, false);
  await start(player, media);
  assert.equal(player.state.error, null);
});
test('manual navigation preserves play intent, ignores repeat-one and boundaries', async () => {
  const { player, media } = setup(list('a', 'b'), { repeat: 'one' });
  assert.equal(await player.previous(), false);
  await start(player, media);
  const p = player.next(); media.plays.at(-1).resolve(); assert.equal(await p, true);
  assert.equal(player.state.currentTrack.id, 'b');
  assert.equal(await player.next(), false);
  player.pause(); assert.equal(await player.previous(), true);
  assert.equal(player.state.currentTrack.id, 'a'); assert.equal(media.paused, true);
});
test('natural completion advances once; repeat-one and final end', async () => {
  const { player, media } = setup(list('a', 'b'));
  await start(player, media); media.end(); media.fire('ended');
  assert.equal(player.state.currentTrack.id, 'b');
  assert.equal(media.plays.length, 2);
  media.plays[1].resolve(); await flush();
  player.setRepeat('one'); media.end();
  assert.equal(player.state.currentTrack.id, 'b');
  assert.equal(media.plays.length, 3);
  media.plays[2].resolve(); await flush();
  player.setRepeat('off'); media.end();
  assert.equal(player.state.status, 'ended');
  assert.equal(media.plays.length, 3);
});
test('different occurrences of one resolved URL reload once without reassigning src', async () => {
  const {player,media}=setup(new Playlist([
    {id:'a',src:'/same.wav'}, {id:'b',src:'https://example.test/same.wav'},
    {id:'c',src:'/other.wav'}
  ]));
  media.ready();await start(player,media);media.currentTime=20;
  let source=media.src,assignments=0;
  Object.defineProperty(media,'src',{get:()=>source,set:value=>{assignments++;source=value;}});
  const loads=media.loads;
  const next=player.next();
  assert.equal(player.state.currentTrack.id,'b');
  assert.equal(media.currentTime,0);
  assert.equal(media.loads,loads+1);
  assert.equal(assignments,0);
  assert.equal(player.state.playPending,true);
  media.ready();media.plays.at(-1).resolve();assert.equal(await next,true);
  const old=player.play();
  player.pause();
  await assert.rejects(old,{name:'AbortError'});
  media.plays.at(-1).resolve();await flush();
  player.select('a');
  assert.equal(player.state.currentTrack.id,'a');
  assert.equal(media.loads,loads+2);
  assert.equal(assignments,0);
  assert.equal(media.paused,true);
  player.select('c');
  assert.equal(assignments,1);
  assert.equal(source,'https://example.test/other.wav');
  assert.equal(media.loads,loads+3);
});
test('playlist replacement preserves active source, metadata edits and position', async () => {
  const { player, media } = setup(); media.ready(); await start(player, media);
  media.currentTime = 32; media.fire('timeupdate'); const loads = media.loads;
  player.setPlaylist(player.state.playlist.withUpdatedTrack({ id: 'a', src: 'https://example.test/a.wav', title: 'renamed' }).withMovedTrack('a', 2));
  assert.equal(media.loads, loads); assert.equal(player.state.currentTime, 32);
  assert.equal(player.state.currentTrack.title, 'renamed'); assert.equal(player.state.currentIndex, 2);
  player.setPlaylist(player.state.playlist.withUpdatedTrack({ id: 'a', src: '/different.wav' }));
  assert.equal(player.state.currentTrack.id, 'b'); assert.equal(media.loads, loads + 1);
  assert.equal(player.state.currentTime, 0); assert.equal(media.paused, true);
});
test('seek clamps to nearest range, handles unknown and live duration', () => {
  const { player, media } = setup();
  assert.throws(() => player.seek(2), { name: 'InvalidStateError' });
  media.ready(Infinity, ranges([10, 20], [30, 40]));
  assert.equal(player.state.duration, null); assert.equal(player.state.isLive, true);
  player.seek(25); assert.equal(media.currentTime, 20);
  player.seek(26); assert.equal(media.currentTime, 30);
  player.seek(100); assert.equal(media.currentTime, 40);
  player.stop(); assert.equal(media.currentTime, 10);
  assert.throws(() => player.seek(NaN), TypeError);
});
test('native error and explicit retry, stale error event without current error ignored', async () => {
  const { player, media } = setup(); const p = player.play();
  const rejected=assert.rejects(p, { name: 'NetworkError' });
  media.error = { code: 2 }; media.fire('error');
  assert.equal(player.state.status,'error');
  assert.equal(player.state.playPending,false);
  await rejected;
  assert.equal(player.state.status, 'error'); assert.equal(player.state.error.code, 'network');
  const loads = media.loads; const retry = player.play();
  assert.equal(media.loads, loads + 1); media.fire('error');
  media.plays.at(-1).resolve(); await retry;
  assert.equal(player.state.status, 'playing');
  media.plays[0].reject(new DOMException('old', 'AbortError')); await flush();
});
test('settings validate, persist across source changes and snapshot is immutable', () => {
  const { player, media } = setup();
  player.setVolume(.4); player.setMuted(true); player.setPlaybackRate(1.5);
  player.setRepeat('all'); player.setShuffle(true); player.select('b');
  assert.equal(media.volume, .4); assert.equal(media.muted, true); assert.equal(media.playbackRate, 1.5);
  assert.equal(player.state.repeat, 'all'); assert.equal(player.state.shuffle, true);
  assert.throws(() => player.setVolume(2), TypeError); assert.throws(() => player.setPlaybackRate(NaN), TypeError);
  assert.throws(() => player.setRepeat('other'), TypeError); assert.throws(() => player.setShuffle(1), TypeError);
  assert.throws(() => { player.state.volume = 1; }, TypeError);
  assert.throws(() => { player.state.seekable.push({ start: 0, end: 1 }); }, TypeError);
});
test('subscriber ordering, failure isolation and reentrant commands', () => {
  const errors = []; const { player } = setup(undefined, { onListenerError: error => errors.push(error) });
  const calls = [];
  player.subscribe(s => { calls.push(['a', s.volume]); if (s.volume === .5) player.setVolume(.3); });
  player.subscribe(s => { calls.push(['b', s.volume]); throw Error('subscriber'); });
  player.setVolume(.5);
  assert.deepEqual(calls, [['a', .5], ['b', .5], ['a', .3], ['b', .3]]);
  assert.equal(errors.length, 2);
});
test('destroy aborts, notifies once and releases resource', async () => {
  const { player, media } = setup(); const states = [];
  const p = player.play(); player.subscribe(s => states.push(s.status));
  player.destroy(); await assert.rejects(p, { name: 'AbortError' });
  assert.equal(media.src, ''); assert.equal(media.paused, true);
  assert.equal(player.state.status, 'destroyed');
  player.destroy(); media.fire('timeupdate'); media.plays[0].resolve(); await flush();
  assert.deepEqual(states, ['destroyed']);
  assert.throws(() => player.pause(), { name: 'InvalidStateError' });
  await assert.rejects(player.play(), { name: 'InvalidStateError' });
  assert.throws(() => player.subscribe(() => {}), { name: 'InvalidStateError' });
});

test('stop after a fatal native error reloads instead of leaving paused error state', async () => {
  const { player, media } = setup(); media.ready();
  media.error = { code: 3 }; media.fire('error');
  const loads = media.loads;
  player.stop();
  assert.equal(media.loads, loads + 1);
  assert.equal(player.state.status, 'loading');
  assert.equal(player.state.error, null);
  media.ready(); await start(player, media);
  assert.equal(player.state.status, 'playing');
});
test('seek completion reconciles ended state when native ended clears asynchronously', async () => {
  const { player, media } = setup(list('a')); media.ready();
  await start(player, media); media.currentTime = 120; media.end();
  assert.equal(player.state.status, 'ended');
  media.seeking = true; player.seek(10);
  media.ended = false; media.seeking = false; media.fire('seeked');
  assert.equal(player.state.status, 'paused');
  assert.equal(player.state.currentTime, 10);
});
test('native error takes priority over an earlier generic play rejection', async () => {
  const { player, media } = setup(); media.ready();
  const pending = player.play(); media.error = { code: 3 }; media.paused = true;
  media.plays[0].reject(new DOMException('generic rejection', 'NotSupportedError'));
  await assert.rejects(pending, { name: 'EncodingError' });
  assert.equal(player.state.status, 'error');
  assert.equal(player.state.error.code, 'decode');
});
test('native settings events update an empty player and failed changes report actual settings', () => {
  const { player, media } = setup(list());
  media.volume = .4; media.fire('volumechange');
  assert.equal(player.state.volume, .4);
  media.playbackRate = 1.25; media.fire('ratechange');
  assert.equal(player.state.playbackRate, 1.25);
  let value = .4;
  Object.defineProperty(media, 'volume', { get: () => value, set: v => { value = Math.min(v, .5); } });
  assert.throws(() => player.setVolume(.8), { name: 'NotSupportedError' });
  assert.equal(player.state.volume, .5);
});

test('scrubbing pauses native audio, previews without seeking and commits only once', async () => {
  const {player,media}=setup();media.ready();await start(player,media);
  let time=20,writes=0;
  Object.defineProperty(media,'currentTime',{get:()=>time,set:value=>{writes++;time=value;}});
  const scrub=player.beginScrub();
  assert.equal(media.paused,true);assert.equal(player.state.status,'paused');
  for(let i=0;i<50;i++)scrub.preview(i);
  assert.equal(player.state.scrubTime,49);assert.equal(player.state.currentTime,20);assert.equal(writes,0);
  const done=scrub.commit();assert.equal(writes,1);assert.equal(time,49);assert.equal(player.state.scrubTime,null);
  media.plays.at(-1).resolve();await done;assert.equal(player.state.status,'playing');
  await scrub.commit();assert.equal(writes,1);
});
test('cancel restores previous intent without seeking; paused scrub does not play', async () => {
  const {player,media}=setup();media.ready();await start(player,media);media.currentTime=12;
  const scrub=player.beginScrub();scrub.preview(80);
  const done=scrub.cancel();media.plays.at(-1).resolve();await done;
  assert.equal(media.currentTime,12);assert.equal(player.state.status,'playing');
  player.pause();const paused=player.beginScrub();paused.preview(44);await paused.commit();
  assert.equal(media.currentTime,44);assert.equal(media.paused,true);assert.equal(media.plays.length,2);
});
test('external commands and source changes supersede scrub without stale seek or resume', async () => {
  const {player,media}=setup();media.ready();await start(player,media);
  const a=player.beginScrub();a.preview(35);player.pause();await a.commit();assert.equal(media.currentTime,0);assert.equal(player.state.scrubTime,null);
  const b=player.beginScrub();b.preview(20);player.select('b');await b.cancel();assert.equal(player.state.currentTrack.id,'b');assert.equal(media.plays.length,1);
  media.ready();const c=player.beginScrub();c.preview(80);player.seek(5);await c.commit();assert.equal(media.currentTime,5);
  const d=player.beginScrub();d.preview(10);player.destroy();await d.commit();assert.equal(player.state.status,'destroyed');
});
test('scrub ownership transfers between views, and metadata edits retain the session', async () => {
  const {player,media}=setup();media.ready();await start(player,media);
  const a=player.beginScrub();a.preview(20);const b=player.beginScrub();b.preview(35);
  await a.commit();assert.equal(player.state.scrubTime,35);assert.equal(media.currentTime,0);
  player.setPlaylist(player.state.playlist.withUpdatedTrack({id:'a',src:'/a.wav',title:'Edited'}));
  assert.equal(player.state.scrubTime,35);const done=b.commit();media.plays.at(-1).resolve();await done;assert.equal(media.currentTime,35);
});
test('seek to end does not unexpectedly restart; error invalidates active scrub', async () => {
  const {player,media}=setup();media.ready();await start(player,media);
  const a=player.beginScrub();a.preview(120);await a.commit();assert.equal(media.currentTime,120);assert.equal(media.plays.length,1);assert.equal(media.paused,true);
  const b=player.beginScrub();b.preview(20);media.error={code:3};media.fire('error');await b.commit();assert.equal(player.state.status,'error');assert.equal(player.state.scrubTime,null);
});
test('terminal native network and decode failures after an end seek clear seeking and allow recovery', async () => {
  for(const [nativeCode,expected,recoverable] of [[2,'network',true],[3,'decode',false]]) {
    const {player,media}=setup(list('a','b'),{repeat:'all'});
    media.ready();await start(player,media);
    const scrub=player.beginScrub();scrub.preview(120);media.seeking=true;
    await scrub.commit();
    assert.equal(player.state.currentTime,120);
    assert.equal(player.state.seeking,true);
    assert.equal(player.state.scrubTime,null);
    assert.equal(media.plays.length,1);
    // Native media can leave seeking true even after a terminal error.
    media.error={code:nativeCode};media.fire('error');
    assert.equal(media.seeking,true);
    assert.equal(player.state.status,'error');
    assert.equal(player.state.error.code,expected);
    assert.equal(player.state.error.recoverable,recoverable);
    assert.equal(player.state.seeking,false);
    assert.equal(player.state.playPending,false);
    assert.equal(player.state.buffering,false);
    assert.equal(player.state.currentTrack.id,'a');
    media.end();
    assert.equal(player.state.currentTrack.id,'a');
    assert.equal(media.plays.length,1);
    const loads=media.loads;
    player.stop();
    assert.equal(media.loads,loads+1);
    assert.equal(player.state.status,'loading');
    assert.equal(player.state.error,null);
    assert.equal(player.state.seeking,false);
    media.ready();player.seek(5);
    assert.equal(player.state.currentTime,5);
    await start(player,media);
    assert.equal(player.state.status,'playing');
    player.destroy();
  }
});

test('lost seekable range invalidates scrub without resuming or writing time', async () => {
  const {player,media}=setup();media.ready();await start(player,media);
  const scrub=player.beginScrub();scrub.preview(25);media.seekable=ranges();media.fire('progress');
  assert.equal(scrub.active,false);assert.equal(player.state.scrubTime,null);await scrub.commit();
  assert.equal(media.currentTime,0);assert.equal(media.paused,true);assert.equal(media.plays.length,1);
});
test('begin while play is pending aborts previous promise and resumes exactly once', async () => {
  const {player,media}=setup();media.ready();const pending=player.play();
  const scrub=player.beginScrub();await assert.rejects(pending,{name:'AbortError'});
  scrub.preview(15);const done=scrub.commit();media.plays[0].reject(new DOMException('late','AbortError'));media.plays[1].resolve();await done;
  assert.equal(media.currentTime,15);assert.equal(player.state.status,'playing');assert.equal(media.plays.length,2);
});

test('changing seekable windows re-clamps scrub preview without writing native time', async () => {
  const {player,media}=setup();media.ready();await start(player,media);
  const scrub=player.beginScrub();scrub.preview(95);
  media.seekable=ranges([20,60],[100,120]);media.fire('progress');
  assert.equal(player.state.scrubTime,100);
  media.seekable=ranges([20,60]);media.fire('progress');
  assert.equal(player.state.scrubTime,60);
  assert.equal(media.currentTime,0);
  const done=scrub.commit();media.plays.at(-1).resolve();await done;
  assert.equal(media.currentTime,60);
});

test('commit at duration does not resume when native currentTime lags the requested seek', async () => {
  const {player,media}=setup();media.ready();await start(player,media);
  let requested=null;
  Object.defineProperty(media,'currentTime',{get:()=>10,set:value=>{requested=value;}});
  const scrub=player.beginScrub();scrub.preview(120);
  const done=scrub.commit();
  // Settle an unexpected extra play so the regression fails without hanging.
  if(media.plays.length>1)media.plays.at(-1).resolve();
  await done;assert.equal(requested,120);assert.equal(media.plays.length,1);assert.equal(media.paused,true);
});

test('repeat of a finite fully seekable source reuses the loaded resource', async () => {
  for (const repeat of ['one', 'all']) {
    const {player, media} = setup(list('a'), {repeat});
    media.ready(); await start(player, media);
    const loads = media.loads;
    media.currentTime = media.duration;
    // Native play() rewinds an ended, seekable audio element.
    const play = media.play.bind(media);
    media.play = () => { if (media.ended) media.currentTime = 0; return play(); };
    media.end();
    assert.equal(media.loads, loads);
    assert.equal(player.state.currentTime, 0);
    assert.equal(player.state.duration, 120);
    assert.equal(player.state.playPending, true);
    media.fire('ended'); // obsolete duplicate event
    assert.equal(media.plays.length, 2);
    media.plays.at(-1).resolve(); await flush();
    assert.equal(player.state.status, 'playing');
    player.destroy();
  }
});
test('repeat of a nonseekable source still reloads it', async () => {
  const {player, media} = setup(list('a'), {repeat:'one'});
  media.ready(120, ranges()); await start(player, media);
  const loads = media.loads;
  media.end();
  assert.equal(media.loads, loads + 1);
  media.plays.at(-1).resolve(); await flush();
  player.destroy();
});

test('native playback events reconcile buffering and an externally paused player', async () => {
  const {player,media}=setup();
  media.ready();
  const pending=player.play();
  media.fire('playing');
  assert.equal(player.state.status,'playing');
  assert.equal(player.state.playPending,true);
  media.plays[0].resolve();await pending;
  media.readyState=2;media.fire('waiting');
  assert.equal(player.state.buffering,true);
  media.fire('canplay'); // stale event; actual readiness is still insufficient
  assert.equal(player.state.buffering,true);
  media.readyState=3;media.fire('canplay');
  assert.equal(player.state.buffering,false);
  media.fire('waiting'); // adequate readiness must not mark buffering
  assert.equal(player.state.buffering,false);
  media.readyState=2;media.fire('waiting');
  assert.equal(player.state.buffering,true);
  media.pause();media.fire('pause');
  assert.equal(player.state.status,'paused');
  assert.equal(player.state.buffering,false);
  media.fire('playing');media.fire('waiting');
  assert.equal(player.state.status,'paused');
  assert.equal(player.state.buffering,false);
  const next=player.next();
  assert.equal(media.plays.length,1);
  assert.equal(await next,true);
  assert.equal(player.state.currentTrack.id,'b');
  player.destroy();
});

test('native errors preserve their classification and recovery contract', async () => {
  const cases=[
    [1,'aborted','AbortError',true],
    [2,'network','NetworkError',true],
    [3,'decode','EncodingError',false],
    [4,'unsupported','NotSupportedError',false]
  ];
  for(const [code,kind,name,recoverable] of cases) {
    const {player,media}=setup();
    const pending=player.play();
    const rejected=assert.rejects(pending,{name});
    media.error={code};media.pause();media.fire('error');
    assert.equal(player.state.status,'error');
    assert.equal(player.state.playPending,false);
    await rejected;
    assert.equal(player.state.status,'error');
    assert.deepEqual({code:player.state.error.code,recoverable:player.state.error.recoverable},{code:kind,recoverable});
    assert.equal(player.state.playPending,false);
    assert.equal(player.state.buffering,false);
    media.plays[0].reject(new DOMException('late','AbortError'));await flush();
    assert.equal(player.state.error.code,kind);
    player.destroy();
  }
});

test('synchronous play rejection and unexpected promise rejection settle without stale intent', async () => {
  const {player,media}=setup();
  const original=media.play.bind(media);
  media.play=()=>{throw new DOMException('blocked','NotAllowedError');};
  await assert.rejects(player.play(),{name:'NotAllowedError'});
  assert.equal(player.state.status,'loading');
  assert.equal(player.state.playPending,false);
  media.ready();media.play=original;
  const pending=player.play();media.pause();media.plays[0].reject('unknown native rejection');
  await assert.rejects(pending,{name:'OperationError'});
  assert.equal(player.state.error.code,'unknown');
  assert.equal(player.state.status,'paused');
  assert.equal(player.state.playPending,false);
  await player.next();
  assert.equal(media.plays.length,1);
  assert.equal(player.state.currentTrack.id,'b');
  player.destroy();
});

test('native play resolution after an unsolicited pause must not report playing', async () => {
  const {player,media}=setup();media.ready();
  const pending=player.play();media.pause();media.plays[0].resolve();
  await assert.rejects(pending,{name:'AbortError'});
  assert.equal(player.state.status,'paused');
  assert.equal(player.state.error.code,'aborted');
  assert.equal(player.state.playPending,false);
  player.destroy();
});

test('rejected native volume and rate changes keep the observable settings accurate', () => {
  const {player,media}=setup();
  player.setVolume(.6);player.setPlaybackRate(1.25);
  Object.defineProperty(media,'volume',{get:()=>.6,set:()=>{throw Error('volume unavailable');}});
  assert.throws(()=>player.setVolume(.8),{name:'NotSupportedError'});
  assert.equal(player.state.volume,.6);
  let rate=1.25;
  Object.defineProperty(media,'playbackRate',{get:()=>rate,set:value=>{rate=value===1.5?1.4:value;}});
  assert.throws(()=>player.setPlaybackRate(1.5),{name:'NotSupportedError'});
  assert.equal(media.defaultPlaybackRate,1.25);
  assert.equal(media.playbackRate,1.25);
  assert.equal(player.state.playbackRate,1.25);
  player.select('b');
  assert.equal(player.state.playbackRate,1.25);
  player.destroy();
});

test('empty playlist transport is inert and replacing an active playlist aborts its pending play', async () => {
  const {player,media}=setup();
  const pending=player.play();
  player.setPlaylist(new Playlist());
  await assert.rejects(pending,{name:'AbortError'});
  assert.equal(player.state.status,'empty');
  assert.equal(player.state.currentTrack,null);
  assert.equal(player.state.currentIndex,-1);
  assert.equal(player.state.duration,null);
  assert.equal(media.src,'');
  const state=player.state,loads=media.loads;
  player.pause();player.stop();media.fire('ended');media.fire('loadedmetadata');
  assert.equal(await player.next(),false);assert.equal(await player.previous(),false);
  assert.equal(player.state,state);assert.equal(media.loads,loads);
  media.plays[0].resolve();await flush();
  assert.equal(player.state,state);
  player.destroy();
});

test('controller rejects malformed options before reading the base or changing native media', () => {
  for(const options of [null,false,0,'',[],()=>{}]) {
    const media=new Media();
    assert.throws(()=>new AudioPlayer(media,()=>assert.fail('invalid options read the base'),options),TypeError);
    assert.equal(media.loads,0);
    assert.equal(media.preload,'');
    assert.equal(media.plays.length,0);
  }
  const media=new Media();
  const player=new AudioPlayer(media,()=> 'https://example.test/');
  assert.equal(player.state.status,'empty');
  player.destroy();
});

test('invalid public controller inputs are rejected without changing the active snapshot', async () => {
  const {player,media}=setup();media.ready();
  const state=player.state;
  for(const action of [()=>player.subscribe(null),()=>player.setPlaylist([]),()=>player.setMuted(1),()=>player.setPlaybackRate(.49),()=>player.seek(-1)])assert.throws(action,TypeError);
  assert.throws(()=>player.select('missing'),RangeError);
  await assert.rejects(player.play('missing'),RangeError);
  assert.equal(player.state,state);
  assert.equal(media.plays.length,0);
  for(const options of [{preload:'invalid'},{onListenerError:1},{playlist:[]}])assert.throws(()=>setup(undefined,options),TypeError);
  player.destroy();
});

test('a failing listener error handler does not interrupt notification delivery', () => {
  const observed=[];
  const {player}=setup(undefined,{onListenerError:()=>{throw Error('reporter failed');}});
  player.subscribe(()=>{throw Error('listener failed');});
  player.subscribe(s=>observed.push(s.volume));
  player.setVolume(.3);player.setVolume(.4);
  assert.deepEqual(observed,[.3,.4]);
  player.destroy();
});

test('navigation during scrub preserves the initial playback intent and invalidates the handle', async () => {
  const {player,media}=setup();media.ready();await start(player,media);
  const session=player.beginScrub();session.preview(25);
  const next=player.next();
  assert.equal(session.active,false);
  await session.commit();
  assert.equal(player.state.currentTrack.id,'b');
  assert.equal(player.state.currentTime,0);
  assert.equal(media.plays.length,2);
  media.plays[1].resolve();assert.equal(await next,true);
  assert.equal(player.state.status,'playing');
  player.destroy();
});


test('SSR imports are safe and browser-dependent creation fails explicitly without a document', () => {
  assert.equal(typeof globalThis.document,'undefined');
  assert.throws(()=>createAudioPlayer(),{name:'NotSupportedError'});
});

test('contradictory zero duration does not invent an end or block scrub resumption', async () => {
  const {player,media}=setup();
  media.ready(0,ranges());
  // A genuinely empty resource still has its native zero duration.
  assert.equal(player.state.duration,0);
  assert.equal(player.state.isLive,false);
  media.seekable=ranges([0,5]);media.fire('progress');
  assert.equal(player.state.duration,null);
  assert.equal(player.state.isLive,false);
  assert.deepEqual(player.state.seekable,[{start:0,end:5}]);
  await start(player,media);
  const scrub=player.beginScrub();scrub.preview(3);
  const committed=scrub.commit();
  assert.equal(media.plays.length,2);
  assert.equal(media.currentTime,3);
  assert.equal(player.state.playPending,true);
  media.plays.at(-1).resolve();await committed;
  assert.equal(player.state.status,'playing');
  const cancel=player.beginScrub();cancel.preview(4);
  const cancelled=cancel.cancel();
  assert.equal(media.plays.length,3);
  assert.equal(media.currentTime,3);
  media.plays.at(-1).resolve();await cancelled;
  assert.equal(player.state.status,'playing');
  // Positive position alone is also evidence against zero duration.
  media.seekable=ranges();media.fire('timeupdate');
  assert.equal(player.state.duration,null);
  // Only actual native metadata establishes the full duration.
  media.ready(12,ranges([0,12]));
  assert.equal(player.state.duration,12);
  const end=player.beginScrub();end.preview(12);
  await end.commit();
  assert.equal(media.plays.length,3);
  assert.equal(media.paused,true);
  assert.equal(player.state.currentTime,12);
  player.destroy();
});

test('native error has priority over an ended event before the error event is delivered', async () => {
  for(const repeat of ['off','one','all']){
    const {player,media}=setup(list('a','b'),{repeat});
    media.ready();await start(player,media);
    const loads=media.loads;
    media.currentTime=120;media.error={code:2};
    media.end(); // Native error already exists, but its event is still queued.
    assert.equal(player.state.currentTrack.id,'a');
    assert.equal(player.state.status,'error');
    assert.equal(player.state.error.code,'network');
    assert.equal(player.state.playPending,false);
    assert.equal(player.state.buffering,false);
    assert.equal(media.plays.length,1);
    assert.equal(media.loads,loads);
    const snapshot=player.state;
    const notifications=[];
    player.subscribe(state=>notifications.push(state));
    media.fire('error');media.fire('ended');media.fire('timeupdate');
    assert.equal(player.state,snapshot);
    assert.equal(notifications.length,0);
    // A changed native error is observable, without reviving playback.
    media.error={code:3};media.fire('progress');
    assert.equal(player.state.error.code,'decode');
    assert.equal(notifications.length,1);
    const retry=player.play();
    assert.equal(media.loads,loads+1);
    media.ready();media.plays.at(-1).resolve();await retry;
    assert.equal(player.state.status,'playing');
    assert.equal(player.state.error,null);
    player.destroy();
  }
});

test('native error discovered on a non-error event rejects pending play once and invalidates scrub', async () => {
  const {player,media}=setup();
  media.ready();
  const pending=player.play();
  const rejected=assert.rejects(pending,{name:'EncodingError'});
  media.error={code:3};media.fire('progress');
  assert.equal(player.state.status,'error');
  assert.equal(player.state.playPending,false);
  await rejected;
  const failed=player.state;
  media.plays[0].resolve();await flush();
  media.fire('error');
  assert.equal(player.state,failed);
  assert.equal(player.state.playPending,false);
  const retry=player.play();media.ready();media.plays.at(-1).resolve();await retry;
  const scrub=player.beginScrub();scrub.preview(10);
  const plays=media.plays.length;
  media.error={code:2};media.fire('durationchange');
  assert.equal(scrub.active,false);
  assert.equal(player.state.scrubTime,null);
  assert.equal(player.state.status,'error');
  assert.equal(player.state.error.code,'network');
  await scrub.commit();await scrub.cancel();
  assert.equal(media.plays.length,plays);
  assert.equal(media.currentTime,0);
  player.destroy();
});

test('explicit play retries an already failed native resource before its error event', async () => {
  const {player,media}=setup();
  media.ready();
  const loads=media.loads;
  media.error={code:2};
  const retry=player.play();
  assert.equal(media.loads,loads+1);
  assert.equal(media.error,null);
  assert.equal(player.state.playPending,true);
  media.fire('error'); // Stale notification from the replaced resource.
  media.ready();media.plays.at(-1).resolve();await retry;
  assert.equal(player.state.status,'playing');
  assert.equal(player.state.error,null);
  player.destroy();
});

test('public settings and metadata commands publish an already present native failure before its event',async()=>{
  for(const mode of ['volume','metadata','pause']){
    const {player,media}=setup();
    media.ready();await start(player,media);
    const seen=[];player.subscribe(state=>seen.push(state));
    media.error={code:2};media.seeking=true;
    if(mode==='volume')player.setVolume(.5);
    else if(mode==='metadata')player.setPlaylist(player.state.playlist.withUpdatedTrack({...player.state.currentTrack,title:'Edited'}));
    else player.pause();
    assert.equal(player.state.status,'error',mode);
    assert.equal(player.state.error.code,'network');
    assert.equal(player.state.seeking,false);
    assert.equal(player.state.buffering,false);
    assert.equal(player.state.playPending,false);
    assert.equal(player.state.currentTrack.id,'a');
    assert.equal(seen.length,1);
    assert.equal(seen[0],player.state);
    if(mode==='volume')assert.equal(player.state.volume,.5);
    if(mode==='metadata')assert.equal(player.state.currentTrack.title,'Edited');
    const before=player.state;
    media.fire('error');
    assert.equal(player.state,before);
    assert.equal(seen.length,1);
    await player.next();
    assert.equal(media.plays.length,1,'failure must clear playback intent');
    assert.equal(player.state.currentTrack.id,'b');
    player.destroy();
  }
});

test('public commands reconcile undelivered native errors during pending play and scrub',async()=>{
  const {player,media}=setup();media.ready();
  const pending=player.play();
  const rejected=assert.rejects(pending,{name:'EncodingError'});
  media.error={code:3};
  player.setMuted(true);
  assert.equal(player.state.status,'error');
  assert.equal(player.state.playPending,false);
  await rejected;
  assert.equal(player.state.status,'error');
  assert.equal(player.state.playPending,false);
  assert.equal(player.state.muted,true);
  media.plays[0].resolve();await flush();
  const retry=player.play();media.ready();media.plays.at(-1).resolve();await retry;
  const scrub=player.beginScrub();scrub.preview(10);
  media.error={code:2};player.setRepeat('all');
  assert.equal(scrub.active,false);
  assert.equal(player.state.scrubTime,null);
  assert.equal(player.state.status,'error');
  assert.equal(player.state.repeat,'all');
  await scrub.commit();
  assert.equal(media.plays.length,2);
  assert.equal(media.currentTime,0);
  player.destroy();
});

test('explicit pause still supersedes a pending play even when a native failure is not yet delivered',async()=>{
  const {player,media}=setup();media.ready();
  const pending=player.play();
  media.error={code:2};
  player.pause();
  await assert.rejects(pending,{name:'AbortError'});
  assert.equal(player.state.status,'error');
  assert.equal(player.state.error.code,'network');
  assert.equal(player.state.playPending,false);
  media.plays[0].reject(new DOMException('late','AbortError'));await flush();
  player.destroy();
});

test('manual navigation does not carry playback intent from an already failed native resource',async()=>{
  for(const mode of ['playing','pending','scrub']){
    for(const direction of ['next','previous']){
      const {player,media}=setup();
      if(direction==='previous')player.select('b');
      media.ready();
      let pending;
      if(mode==='pending')pending=assert.rejects(player.play(),{name:'AbortError'});
      else await start(player,media);
      const scrub=mode==='scrub'?player.beginScrub():null;
      if(scrub)scrub.preview(25);
      const plays=media.plays.length;
      media.error={code:2};
      const navigation=player[direction]();
      // Assert before awaiting: an unwanted native play would never settle.
      assert.equal(media.plays.length,plays,mode+' '+direction);
      assert.equal(player.state.currentTrack.id,direction==='next'?'b':'a');
      assert.equal(player.state.status,'loading');
      assert.equal(player.state.error,null);
      assert.equal(player.state.playPending,false);
      assert.equal(player.state.scrubTime,null);
      if(scrub){assert.equal(scrub.active,false);await scrub.commit();}
      assert.equal(await navigation,true);
      if(pending)await pending;
      media.plays[0].resolve();await flush();
      media.fire('error');
      assert.equal(player.state.status,'loading');
      assert.equal(media.paused,true);
      player.destroy();
    }
  }
});

test('navigation at a playlist boundary reconciles a native failure without reloading',async()=>{
  const {player,media}=setup();
  media.ready();await start(player,media);
  const loads=media.loads;
  media.error={code:3};
  assert.equal(await player.previous(),false);
  assert.equal(player.state.status,'error');
  assert.equal(player.state.error.code,'decode');
  assert.equal(media.loads,loads);
  assert.equal(media.plays.length,1);
  assert.equal(player.state.currentTrack.id,'a');
  player.destroy();
});

test('explicit play supersedes a pending attempt whose native resource has already failed',async()=>{
  for(const outcome of ['resolve','reject']){
    const {player,media}=setup();
    media.ready();
    const first=player.play();
    assert.equal(player.play()===first,true);
    // Compare promise identity as a boolean; inspecting an unresolved
    // Promise can produce engine-specific assertion serialization failures.
    const superseded=first.then(()=>null,error=>error.name);
    const loads=media.loads;
    media.error={code:2};
    const retry=player.play();
    const retryResult=retry.then(()=>null,error=>error.name);
    try {
      assert.equal(retry===first,false,'a failed pending attempt must not be coalesced');
      assert.equal(media.loads,loads+1);
      assert.equal(media.error,null);
      assert.equal(media.plays.length,2);
      assert.equal(player.state.playPending,true);
      assert.equal(player.play()===retry,true);
      assert.equal(await superseded,'AbortError');
      const before=player.state;
      if(outcome==='resolve')media.plays[0].resolve();
      else media.plays[0].reject(new DOMException('obsolete failure','NetworkError'));
      await flush();
      media.fire('error');
      assert.equal(player.state,before);
      media.ready();media.plays[1].resolve();
      assert.equal(await retryResult,null);
      assert.equal(player.state.status,'playing');
      assert.equal(player.state.error,null);
      assert.equal(player.state.playPending,false);
    } finally {
      player.destroy();
      // Always release the simulated native requests, including on failure.
      for(const attempt of media.plays)attempt.resolve();
      // A broken retry can orphan the first promise. Drain the native
      // reactions without waiting forever for an unreachable resolver.
      await flush();
    }
  }
});

test('scrub invalidates a disappeared native range before its notification on preview, commit or cancel',async()=>{
  for(const action of ['preview','commit','cancel']){
    for(const failed of [false,true]){
      const {player,media}=setup();media.ready();await start(player,media);
      const scrub=player.beginScrub();scrub.preview(25);
      if(failed)media.error={code:2};else media.seekable=ranges();
      const plays=media.plays.length;
      let writes=0,time=media.currentTime;
      Object.defineProperty(media,'currentTime',{get:()=>time,set:value=>{writes++;time=value;}});
      if(action==='preview')assert.doesNotThrow(()=>scrub.preview(35));
      else {
        const result=scrub[action]();
        // Settle an unexpected extra play before asserting so mutants cannot
        // turn this regression into an unresolved test promise.
        if(media.plays.length>plays)media.plays.at(-1).resolve();
        await assert.doesNotReject(result);
      }
      assert.equal(scrub.active,false,action+' failed='+failed);
      assert.equal(player.state.scrubTime,null);
      assert.equal(media.plays.length,plays);
      assert.equal(writes,0);
      assert.equal(media.paused,true);
      assert.equal(player.state.status,failed?'error':'paused');
      if(failed)assert.equal(player.state.error.code,'network');
      else assert.deepEqual(player.state.seekable,[]);
      await scrub.commit();await scrub.cancel();
      assert.equal(writes,0);
      player.destroy();
    }
  }
});

test('public settings publication reclamps or invalidates scrub before native range events',async()=>{
  const {player,media}=setup();media.ready();await start(player,media);
  const scrub=player.beginScrub();scrub.preview(95);
  media.seekable=ranges([20,60],[100,120]);
  player.setVolume(.5);
  assert.equal(player.state.scrubTime,100);
  assert.equal(player.state.currentTime,0);
  assert.equal(scrub.active,true);
  media.seekable=ranges([20,60]);
  player.setMuted(true);
  assert.equal(player.state.scrubTime,60);
  assert.equal(player.state.currentTime,0);
  media.seekable=ranges();
  player.setRepeat('all');
  assert.equal(scrub.active,false);
  assert.equal(player.state.scrubTime,null);
  assert.deepEqual(player.state.seekable,[]);
  assert.equal(media.plays.length,1);
  assert.equal(media.paused,true);
  await scrub.commit();await scrub.cancel();
  player.destroy();
});

test('native pause before its event is reconciled by settings and boundary navigation',async()=>{
  for(const action of ['settings','boundary']){
    const {player,media}=setup();
    try{
      media.ready();await start(player,media);
      media.readyState=2;media.fire('waiting');
      assert.equal(player.state.buffering,true);
      const seen=[];player.subscribe(state=>seen.push(state));
      const loads=media.loads;
      media.pause();
      if(action==='settings')player.setVolume(.5);
      else assert.equal(await player.previous(),false);
      assert.equal(player.state.status,'paused');
      assert.equal(player.state.buffering,false);
      assert.equal(player.state.playPending,false);
      assert.equal(media.loads,loads);
      assert.equal(seen.length,1);
      const snapshot=player.state;
      media.fire('pause');
      assert.equal(player.state,snapshot);
      assert.equal(seen.length,1);
      const navigation=player.next();
      // A broken implementation may attempt autoplay; settle it safely.
      if(media.plays.length>1)media.plays.at(-1).resolve();
      assert.equal(await navigation,true);
      assert.equal(media.plays.length,1);
      assert.equal(player.state.currentTrack.id,'b');
    }finally{player.destroy();}
  }
});

test('native interruption before its pause event does not resume a new scrub or adjacent track',async()=>{
  for(const action of ['commit','cancel','next','previous']){
    const {player,media}=setup();
    try{
      if(action==='previous')player.select('b');
      media.ready();await start(player,media);
      media.pause();
      const session=action==='commit'||action==='cancel'?player.beginScrub():null;
      if(session)session.preview(20);
      const done=session?session[action]():player[action]();
      if(media.plays.length>1)media.plays.at(-1).resolve();
      await done;
      assert.equal(media.plays.length,1,action);
      assert.equal(media.paused,true);
      assert.equal(player.state.playPending,false);
      if(session){
        assert.equal(player.state.currentTime,action==='commit'?20:0);
        assert.equal(player.state.status,'paused');
        assert.equal(session.active,false);
      }else assert.equal(player.state.currentTrack.id,action==='next'?'b':'a');
    }finally{player.destroy();}
  }
});

test('publishing a native pause preserves pending play and natural-end semantics',async()=>{
  const {player,media}=setup();
  try{
    media.ready();
    const pending=player.play();
    const result=pending.then(()=>null,error=>error.name);
    media.fire('playing');
    media.pause();
    player.setMuted(true);
    assert.equal(player.state.playPending,true);
    media.plays[0].resolve();
    assert.equal(await result,'AbortError');
    const retry=player.play();media.plays.at(-1).resolve();await retry;
    media.currentTime=media.duration;media.ended=true;media.paused=true;
    player.setVolume(.5);
    // A settings snapshot must not consume the natural completion intent.
    assert.equal(player.state.currentTrack.id,'a');
    media.fire('ended');
    assert.equal(player.state.currentTrack.id,'b');
    assert.equal(media.plays.length,3);
    media.plays.at(-1).resolve();await flush();
    assert.equal(player.state.status,'playing');
  }finally{player.destroy();}
});

test('metadata readiness is reflected by a public snapshot before its native notification',async()=>{
  const {player,media}=setup();
  try{
    assert.equal(player.state.status,'loading');
    media.duration=90;media.seekable=ranges([0,90]);media.readyState=1;
    player.setVolume(.5);
    assert.equal(player.state.status,'ready');
    assert.equal(player.state.duration,90);
    assert.equal(player.state.playPending,false);
    assert.equal(player.state.buffering,false);
    assert.equal(media.plays.length,0);
    const ready=player.state;
    media.fire('loadedmetadata');assert.equal(player.state,ready);
    player.select('b');
    assert.equal(player.state.status,'loading');
    media.duration=45;media.readyState=1;media.seekable=ranges([0,45]);
    player.pause();
    assert.equal(player.state.status,'paused');
    assert.equal(player.state.duration,45);
    media.fire('loadedmetadata');assert.equal(player.state.status,'paused');
  }finally{player.destroy();}
});

test('queued playing and native play settlement cannot clear a current buffering interruption',async()=>{
  const {player,media}=setup();
  try{
    media.ready();
    const pending=player.play();
    const result=pending.then(()=>null,error=>error.name);
    media.readyState=2;media.fire('waiting');
    assert.equal(player.state.buffering,true);
    media.fire('playing');
    assert.equal(player.state.status,'playing');
    assert.equal(player.state.buffering,true);
    media.plays[0].resolve();assert.equal(await result,null);
    assert.equal(player.state.playPending,false);
    assert.equal(player.state.buffering,true);
    const stalled=player.state;
    media.fire('canplay');assert.equal(player.state,stalled);
    media.readyState=3;
    player.setMuted(true);
    assert.equal(player.state.buffering,false);
    assert.equal(player.state.status,'playing');
    const recovered=player.state;
    media.fire('canplay');assert.equal(player.state,recovered);
    media.fire('waiting');assert.equal(player.state,recovered);
    media.readyState=2;media.fire('waiting');
    assert.equal(player.state.buffering,true);
    media.readyState=4;media.fire('progress');
    assert.equal(player.state.buffering,false);
  }finally{player.destroy();}
});

test('buffering clears at native completion without consuming natural traversal intent',async()=>{
  const {player,media}=setup();
  try{
    media.ready();await start(player,media);
    media.readyState=2;media.fire('waiting');
    assert.equal(player.state.buffering,true);
    media.ended=true;media.paused=true;media.currentTime=media.duration;
    player.setVolume(.5);
    assert.equal(player.state.buffering,false);
    assert.equal(player.state.currentTrack.id,'a');
    media.fire('ended');
    assert.equal(player.state.currentTrack.id,'b');
    assert.equal(media.plays.length,2);
    media.plays[1].resolve();await flush();
    assert.equal(player.state.status,'playing');
  }finally{player.destroy();}
});

test('native ended flag is reconciled on any publication after a seek away from completion',async()=>{
  for(const action of ['seek','scrub']){
    const {player,media}=setup(list('a'));
    try{
      media.ready();await start(player,media);
      media.currentTime=120;media.end();
      assert.equal(player.state.status,'ended');
      media.seeking=true;
      if(action==='seek')player.seek(10);
      else {
        const session=player.beginScrub();session.preview(10);
        await session.commit();
      }
      assert.equal(player.state.status,'ended','native completion has not cleared yet');
      assert.equal(player.state.currentTime,10);
      media.ended=false;media.seeking=false;
      player.setVolume(.5);
      assert.equal(player.state.status,'paused');
      assert.equal(player.state.seeking,false);
      assert.equal(player.state.currentTime,10);
      assert.equal(media.plays.length,1);
      const snapshot=player.state;
      media.fire('seeked');media.fire('timeupdate');
      assert.equal(player.state,snapshot);
    }finally{player.destroy();}
  }
});

test('retry of an ended recording keeps its pending playback separate from paused seek completion',async()=>{
  const {player,media}=setup(list('a'));
  try{
    media.ready();await start(player,media);
    media.currentTime=120;media.end();
    assert.equal(player.state.status,'ended');
    const retry=player.play();
    const result=retry.then(()=>null,error=>error.name);
    assert.equal(player.state.playPending,true);
    assert.equal(player.state.status,'ended');
    player.setMuted(true);
    assert.equal(player.state.status,'ended');
    media.fire('playing');
    assert.equal(player.state.status,'playing');
    media.plays.at(-1).resolve();
    assert.equal(await result,null);
    assert.equal(player.state.status,'playing');
    assert.equal(player.state.playPending,false);
  }finally{player.destroy();}
});

test('native seek setter failures publish the actual position and invalidate obsolete scrub state',async()=>{
  for(const changed of [false,true]){
    const {player,media}=setup();
    try{
      media.ready();await start(player,media);
      const session=player.beginScrub();session.preview(25);
      let actual=media.currentTime;
      const error=new DOMException('Native seek failed','InvalidStateError');
      Object.defineProperty(media,'currentTime',{get:()=>actual,set:value=>{if(changed)actual=value;throw error;}});
      const observed=[];player.subscribe(state=>observed.push(state));
      assert.throws(()=>player.seek(10),value=>value===error);
      assert.equal(session.active,false);
      assert.equal(player.state.scrubTime,null);
      assert.equal(player.state.currentTime,changed?10:0);
      assert.equal(player.state.status,'paused');
      assert.equal(player.state.playPending,false);
      assert.equal(media.plays.length,1);
      assert.equal(observed.length,1);
      await session.commit();await session.cancel();
      assert.equal(player.state,observed[0]);
    }finally{
      Object.defineProperty(media,'currentTime',{value:0,writable:true,configurable:true,enumerable:true});
      player.destroy();
    }
  }
});

test('native stop seek failure still publishes canceled play and paused state',async()=>{
  for(const pending of [false,true]){
    const {player,media}=setup();
    try{
      media.ready();
      const request=player.play();
      const result=request.then(()=>null,error=>error.name);
      if(!pending){media.plays[0].resolve();await result;}
      media.currentTime=17;media.fire('timeupdate');
      const error=new DOMException('Native stop seek failed','InvalidStateError');
      Object.defineProperty(media,'currentTime',{get:()=>17,set:()=>{throw error;}});
      assert.throws(()=>player.stop(),value=>value===error);
      assert.equal(player.state.status,'paused');
      assert.equal(player.state.currentTime,17);
      assert.equal(player.state.playPending,false);
      assert.equal(player.state.scrubTime,null);
      assert.equal(media.paused,true);
      if(pending){
        assert.equal(await result,'AbortError');
        media.plays[0].resolve();await flush();
        assert.equal(player.state.status,'paused');
      }
    }finally{
      Object.defineProperty(media,'currentTime',{value:0,writable:true,configurable:true,enumerable:true});
      player.destroy();
    }
  }
});

test('native mixer quantization accepts only bounded deviations and publishes actual volume',()=>{
  const media=new Media();
  let actual=1;
  let transform=value=>value;
  Object.defineProperty(media,'volume',{configurable:true,get:()=>actual,set(value){actual=transform(value);}});
  // Construction accepts the same bounded representation error as a setter.
  transform=value=>value===.4?.39999160170555115:value;
  let player;
  assert.doesNotThrow(()=>{player=new AudioPlayer(media,()=> 'https://example.test/',{playlist:list('a'),volume:.4});});
  try{
    assert.equal(player.state.volume,.39999160170555115);
    const observed=[];player.subscribe(state=>observed.push(state.volume));
    for(const [requested,effective] of [
      [.5,.5000011920928955],[.1234,.12340465933084488],
      [.99999,1],[.25,.25+0.000049],[.25,.25-0.000049],
      [0,0],[1,1]
    ]){
      transform=()=>effective;
      assert.doesNotThrow(()=>player.setVolume(requested));
      assert.equal(player.state.volume,effective);
      assert.equal(observed.at(-1),effective);
    }
    for(const [requested,effective] of [
      [.25,.25+0.000051],[.25,.25-0.000051],
      [0,0.000001],[1,.999999],[.6,.2]
    ]){
      transform=()=>effective;
      assert.throws(()=>player.setVolume(requested),{name:'NotSupportedError'});
      assert.equal(player.state.volume,effective);
    }
    transform=()=>actual;
    assert.throws(()=>player.setVolume(.8),{name:'NotSupportedError'});
    assert.equal(player.state.volume,.2);
  }finally{player.destroy();}
});

test('native volume rejection preserves the effective setting even when the setter changes it and throws',()=>{
  const {player,media}=setup();
  let actual=media.volume;
  Object.defineProperty(media,'volume',{configurable:true,get:()=>actual,set(value){actual=value;throw Error('native volume failure');}});
  try{
    assert.throws(()=>player.setVolume(.75),{name:'NotSupportedError'});
    assert.equal(player.state.volume,.75);
  }finally{player.destroy();}
});

test('confirmed zero-duration completion stops automatic repeat but permits explicit navigation',async()=>{
  for(const [ids,repeat] of [[['a'],'one'],[['a'],'all'],[['a','b'],'all'],[['a','b'],'one']]){
    const {player,media}=setup(list(...ids),{repeat});
    media.ready(0,ranges());await start(player,media);
    const loads=media.loads,plays=media.plays.length;
    media.end();media.fire('ended');
    assert.equal(player.state.status,'ended');
    assert.equal(player.state.playPending,false);
    assert.equal(player.state.currentTrack.id,'a');
    assert.equal(media.loads,loads);assert.equal(media.plays.length,plays);
    assert.equal(await player.next(),ids.length>1);
    player.destroy();
  }
});
test('zero-duration completion without repeat can advance and contradictory zero is not empty',async()=>{
  const {player,media}=setup(list('a','b'));
  media.ready(0,ranges());await start(player,media);
  media.end();assert.equal(player.state.currentTrack.id,'b');
  media.plays.at(-1).resolve();await flush();
  player.setRepeat('one');media.ready(0,ranges([0,5]));media.currentTime=5;
  const plays=media.plays.length;
  media.end();assert.equal(media.plays.length,plays+1);
  media.plays.at(-1).resolve();await flush();
  assert.equal(player.state.status,'playing');player.destroy();
});

test('fulfilled native play at completion resolves and traverses exactly once',async()=>{
  for(const [ids,repeat,expected] of [
    [['a'],'off',null],[['a','b'],'off','b'],[['a','b'],'one','a'],
    [['a'],'all','a'],[['a','b'],'all','b']
  ]){
    const {player,media}=setup(list(...ids),{repeat});
    try{
      media.ready(.125);
      const play=media.play.bind(media);
      media.play=()=>{if(media.ended)media.currentTime=0;return play();};
      const states=[];player.subscribe(state=>states.push(state));
      const first=player.play();
      // The successful native play reaction is delivered at a real native
      // completion, before a queued ended event is handled.
      media.currentTime=.125;media.ended=true;media.paused=true;
      media.plays[0].resolve();
      assert.equal(await first.then(()=>null,error=>error.name),null);
      assert.equal(player.state.error,null);
      assert.equal(player.state.currentTrack.id,expected??'a');
      assert.equal(player.state.playPending,expected!==null);
      assert.equal(media.plays.length,expected===null?1:2);
      assert.equal(media.loads,expected==='b'?2:1);
      const snapshot=player.state;
      media.fire('ended');
      assert.equal(player.state,snapshot,'old ended event must not traverse twice');
      assert.ok(states.every(state=>state.error===null));
      if(expected===null)assert.equal(player.state.status,'ended');
      else{
        media.plays[1].resolve();await flush();
        assert.equal(player.state.status,'playing');
        assert.equal(player.state.playPending,false);
      }
    }finally{player.destroy();}
  }
});

test('native error, rejected play and explicit cancellation still take precedence over completion',async()=>{
  for(const reason of ['native','rejected','canceled']){
    const {player,media}=setup(list('a','b'));
    try{
      media.ready(.125);
      const pending=player.play();
      const outcome=pending.then(()=>null,error=>error.name);
      media.currentTime=.125;media.ended=true;media.paused=true;
      if(reason==='native'){
        media.error={code:2};media.plays[0].resolve();
      }else if(reason==='rejected'){
        media.plays[0].reject(new DOMException('native abort','AbortError'));
      }else{
        player.pause();media.plays[0].resolve();
      }
      assert.equal(await outcome,reason==='native'?'NetworkError':'AbortError');
      media.fire('ended');
      assert.equal(player.state.currentTrack.id,'a');
      assert.equal(media.plays.length,1);
      assert.equal(player.state.playPending,false);
      assert.equal(player.state.error?.code??null,reason==='native'?'network':reason==='rejected'?'aborted':null);
    }finally{player.destroy();}
  }
});

test('async subscriber failures reach the error handler without delaying delivery or leaking rejections', async () => {
  const failure = Error('async listener');
  const errors = [], delivered = [];
  const { player } = setup(undefined, { async onListenerError(error) {
    errors.push(error);
    throw Error('async reporter');
  } });
  player.subscribe(async () => { throw failure; });
  player.subscribe(state => delivered.push(state.volume));
  player.setVolume(.5);
  assert.deepEqual(delivered, [.5]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(errors, [failure]);
  player.destroy();
});

test('destroy finishes releasing the native source and subscriptions after a cleanup failure', t => {
  const { player, media } = setup();
  const states = [];
  player.subscribe(state => states.push(state.status));
  const failure = new Error('removal failed');
  const remove = media.removeEventListener.bind(media);
  const removals = t.mock.method(media, 'removeEventListener', (type, callback) => {
    remove(type, callback);
    if (type === 'loadedmetadata') throw failure;
  });

  assert.throws(() => player.destroy(), error => error === failure);
  assert.equal(getEventListeners(media, 'volumechange').length, 0);
  assert.equal(media.src, '');
  assert.equal(media.paused, true);
  assert.ok(removals.mock.calls.some(call => call.arguments[0] === 'volumechange'));
  assert.equal(player.state.status, 'destroyed');
  media.fire('volumechange');
  player.destroy();
  assert.deepEqual(states, ['destroyed']);
});

test('failed native registration releases the source and previously installed listeners', t => {
  const media = new Media();
  const failure = new Error('registration failed');
  const add = media.addEventListener.bind(media);
  t.mock.method(media, 'addEventListener', (type, callback) => {
    add(type, callback);
    if (type === 'canplay') throw failure;
  });
  assert.throws(() => new AudioPlayer(media, () => 'https://example.test/', {
    playlist: list('a'),
  }), error => error === failure);
  assert.equal(getEventListeners(media, 'loadedmetadata').length, 0);
  assert.equal(getEventListeners(media, 'canplay').length, 0);
  assert.equal(media.src, '');
  let reads = 0;
  Object.defineProperty(media, 'readyState', { get() { reads++; return 1; } });
  media.fire('loadedmetadata');
  media.fire('canplay');
  assert.equal(reads, 0);
});

test('a play rejection with an unreadable name settles as unknown and permits retry', async () => {
  const { player, media } = setup();
  const reason = Object.defineProperty(new Error(), 'name', { get() { throw Error('unreadable'); } });
  try {
    const result = player.play().catch(error => error.name);
    media.plays[0].reject(reason);
    await flush();
    assert.equal(player.state.playPending, false);
    assert.equal(await result, 'OperationError');
    assert.equal(player.state.error.code, 'unknown');
    await start(player, media);
    assert.equal(player.state.status, 'playing');
  } finally { player.destroy(); }
});

test('playback failures keep their classification across realms', async () => {
  const { player, media } = setup();
  try {
    const pending = player.play();
    media.plays[0].reject(runInNewContext("Object.assign(new Error(), { name: 'NotAllowedError' })"));
    await assert.rejects(pending, { name: 'NotAllowedError' });
    assert.equal(player.state.error.code, 'not-allowed');
  } finally { player.destroy(); }
});

test('a seek separates playback progress samples before queued seek events arrive', async () => {
  const { player, media } = setup();
  media.ready(10);
  const pending = player.play();
  media.readyState = 2;
  media.fire('waiting');
  media.played = ranges([0, 2]);
  media.currentTime = 2;
  media.fire('timeupdate');

  // Native playback advanced a little before the seek, which then
  // completed inside that played range before its events were delivered.
  media.played = ranges([0, 2.5]);
  player.seek(2.25);
  media.fire('timeupdate');
  assert.equal(player.state.playPending, true);
  media.fire('seeking');
  media.fire('seeked');
  media.plays[0].resolve();
  await pending;
  assert.equal(player.state.status, 'playing');
  player.destroy();
});

test('a mute setter that changes the native setting before throwing still publishes it', () => {
  const { player, media } = setup();
  const failure = new DOMException('Mixer unavailable', 'NotSupportedError');
  let muted = false;
  Object.defineProperty(media, 'muted', {
    get() { return muted; },
    set(value) { muted = value; throw failure; }
  });
  const updates = [];
  player.subscribe(state => updates.push(state.muted));
  assert.throws(() => player.setMuted(true), error => error === failure);
  assert.equal(player.state.muted, true);
  media.fire('volumechange');
  assert.deepEqual(updates, [true]);
  player.destroy();
});

test('a failed default rate rollback does not strand a partially accepted playback rate', () => {
  const {player,media}=setup();
  let active=1, fallback=1;
  Object.defineProperties(media,{
    defaultPlaybackRate:{get:()=>fallback,set:value=>{
      if(value===1)throw new Error('default locked');
      fallback=value;
    }},
    playbackRate:{get:()=>active,set:value=>{active=value===1.5?1.4:value;}}
  });
  try {
    assert.throws(()=>player.setPlaybackRate(1.5),{name:'NotSupportedError'});
    assert.equal(media.playbackRate,1);
    assert.equal(player.state.playbackRate,1);
  } finally {player.destroy();}
});

test('rejected seeks and new scrubs invalidate a stale preview before native events arrive', () => {
  for (const command of ['seek', 'beginScrub']) {
    for (const failure of ['range', 'decode']) {
      const { player, media } = setup();
      media.ready();
      const session = player.beginScrub();
      session.preview(42);
      if (failure === 'range') media.seekable = ranges();
      else media.error = { code: 3 };

      assert.throws(() => player[command](10), { name: 'InvalidStateError' });
      assert.equal(session.active, false, command + ' ' + failure);
      assert.equal(player.state.scrubTime, null);
      if (failure === 'range') assert.deepEqual(player.state.seekable, []);
      else assert.equal(player.state.error.code, 'decode');
      player.destroy();
    }
  }
});

test('a short recording that played and ended before the play reaction succeeds once', async () => {
  for (const ids of [['a'], ['a', 'b']]) {
    const { player, media } = setup(list(...ids));
    try {
      media.ready(.125);
      const outcome = player.play().then(() => 'played', error => error.name);
      media.fire('playing');
      assert.equal(player.state.playPending, true);
      media.currentTime = .125;
      media.end();
      media.plays[0].resolve();
      assert.equal(await outcome, 'played');
      media.fire('ended');
      assert.equal(player.state.currentTrack.id, ids.at(-1));
      assert.equal(media.plays.length, ids.length);
      assert.equal(player.state.error, null);
      if (ids.length === 2) {
        assert.equal(player.state.playPending, true);
        media.plays[1].resolve();
        await flush();
        assert.equal(player.state.status, 'playing');
      } else assert.equal(player.state.status, 'ended');
    } finally { player.destroy(); }
  }
});

test('ended never masks a rejected or superseded play after playing', async () => {
  for (const order of ['rejected-first', 'ended-first', 'canceled']) {
    const { player, media } = setup(list('a', 'b'));
    try {
      media.ready(.125);
      const outcome = player.play().then(() => 'played', error => error.name);
      media.fire('playing');
      media.currentTime = .125;
      const deny = () => media.plays[0].reject(new DOMException('denied', 'NotAllowedError'));
      if (order === 'rejected-first') deny();
      media.end();
      if (order === 'ended-first') { await flush(); deny(); }
      if (order === 'canceled') { player.pause(); media.plays[0].resolve(); }
      assert.equal(await outcome, order === 'canceled' ? 'AbortError' : 'NotAllowedError');
      assert.equal(player.state.currentTrack.id, 'a');
      assert.equal(player.state.playPending, false);
      assert.equal(media.plays.length, 1);
    } finally { player.destroy(); }
  }
});

test('a fulfilled play at EOF also succeeds without a preceding playing notification', async () => {
  const { player, media } = setup(list('a', 'b'));
  try {
    media.ready(.125);
    const outcome = player.play().then(() => 'played', error => error.name);
    media.currentTime = .125;
    media.end();
    assert.equal(player.state.currentTime, .125);
    assert.equal(player.state.playPending, true);
    media.plays[0].resolve();
    assert.equal(await outcome, 'played');
    assert.equal(player.state.currentTrack.id, 'b');
    assert.equal(media.plays.length, 2);
    media.plays[1].resolve();
    await flush();
    assert.equal(player.state.status, 'playing');
  } finally { player.destroy(); }
});

test('the player accepts playlists with precomputed waveform data without Object.hasOwn', () => {
  const hasOwn = Object.hasOwn;
  let player;
  try {
    Object.hasOwn = undefined;
    const playlist = new Playlist([{ id: 'a', src: '/a.wav', waveform: [0, .75] }]);
    ({ player } = setup(playlist));
    assert.deepEqual(player.state.currentTrack.waveform, [0, .75]);
  } finally {
    Object.hasOwn = hasOwn;
    player?.destroy();
  }
});

test('zero-duration snapshots interpret the same native range and position sample they publish', () => {
  const cases=[
    { name:'contracting range', first:[[0,5]], second:[], times:[0,0], duration:0, expected:null },
    { name:'expanding range', first:[], second:[[0,5]], times:[0,0], duration:0, expected:0 },
    { name:'advancing position', first:[], second:[], times:[0,2], duration:0, expected:0 },
    { name:'retreating position', first:[], second:[], times:[2,0], duration:0, expected:null },
    { name:'stable empty', first:[], second:[], times:[0,0], duration:0, expected:0 },
    { name:'stable positive range', first:[[0,5]], second:[[0,5]], times:[0,0], duration:0, expected:null },
    { name:'stable positive position', first:[], second:[], times:[2,2], duration:0, expected:null },
    { name:'known native duration', first:[[0,5]], second:[], times:[2,0], duration:12, expected:12 },
    { name:'unknown native duration', first:[[0,5]], second:[], times:[2,0], duration:NaN, expected:null },
    { name:'live native duration', first:[[20,25]], second:[], times:[22,0], duration:Infinity, expected:null },
  ];
  for(const sample of cases){
    const {player,media}=setup(list('a'));
    try {
      media.ready(10);media.duration=sample.duration;
      let rangeReads=0,timeReads=0;
      Object.defineProperty(media,'seekable',{configurable:true,get(){return ranges(...(rangeReads++===0?sample.first:sample.second));}});
      Object.defineProperty(media,'currentTime',{configurable:true,get(){return sample.times[Math.min(timeReads++,1)];}});
      const delivered=[];player.subscribe(state=>delivered.push(state));
      player.setVolume(.8);
      assert.equal(delivered.length,1,sample.name);
      const state=delivered[0];
      assert.equal(state.duration,sample.expected,sample.name);
      assert.equal(state.currentTime,sample.times[0],sample.name);
      assert.deepEqual(state.seekable,sample.first.map(([start,end])=>({start,end})),sample.name);
      assert.equal(state.isLive,sample.duration===Infinity,sample.name);
      assert.equal(rangeReads,1,`${sample.name}: range read once`);
      assert.equal(timeReads,1,`${sample.name}: playhead read once`);
      assert.equal(state,player.state,sample.name);
      assert.ok(Object.isFrozen(state)&&Object.isFrozen(state.seekable)&&state.seekable.every(Object.isFrozen));
    }finally{
      Object.defineProperty(media,'seekable',{configurable:true,writable:true,value:ranges()});
      Object.defineProperty(media,'currentTime',{configurable:true,writable:true,value:0});
      player.destroy();
    }
  }
});

test('zero-duration snapshot reentry preserves each published native sample and its scrub bounds', () => {
  const {player,media}=setup(list('a'));
  try {
    media.ready(0,ranges([0,5]));
    const scrub=player.beginScrub();scrub.preview(4);
    let rangeReads=0,timeReads=0;
    Object.defineProperty(media,'seekable',{configurable:true,get(){return rangeReads++===0?ranges([0,2]):ranges();}});
    Object.defineProperty(media,'currentTime',{configurable:true,get(){timeReads++;return 0;}});
    const states=[];
    player.subscribe(state=>{
      states.push(state);
      if(state.volume===.8)player.setVolume(.6);
    });
    player.setVolume(.8);
    assert.equal(states.length,2);
    assert.equal(states[0].duration,null);
    assert.deepEqual(states[0].seekable,[{start:0,end:2}]);
    assert.equal(states[0].scrubTime,2);
    assert.equal(states[0].isLive,false);
    assert.equal(states[1].duration,0);
    assert.deepEqual(states[1].seekable,[]);
    assert.equal(states[1].scrubTime,null);
    assert.equal(rangeReads,2);assert.equal(timeReads,2);
    assert.equal(player.state,states[1]);
    assert.deepEqual(states[0].seekable,[{start:0,end:2}]);
  }finally{
    Object.defineProperty(media,'seekable',{configurable:true,writable:true,value:ranges()});
    Object.defineProperty(media,'currentTime',{configurable:true,writable:true,value:0});
    player.destroy();
  }
});

test('native zero duration at HAVE_NOTHING remains unknown without querying seekable', () => {
  const {player,media}=setup(list('a'));
  try {
    media.duration=0;media.readyState=0;
    let reads=0;
    Object.defineProperty(media,'seekable',{configurable:true,get(){reads++;throw new Error('seekable before metadata');}});
    player.setVolume(.8);
    assert.equal(player.state.duration,null);
    assert.equal(player.state.isLive,false);
    assert.equal(player.state.currentTime,0);
    assert.deepEqual(player.state.seekable,[]);
    assert.equal(reads,0);
  }finally{
    Object.defineProperty(media,'seekable',{configurable:true,writable:true,value:ranges()});
    player.destroy();
  }
});

test('settled subscription results cannot replay work or produce a spurious listener error', async () => {
  const errors = [];
  const { player } = setup(undefined, { onListenerError: error => errors.push(error) });
  const result = {};
  const completed = Promise.resolve(result);
  result.then = () => { throw new Error('fulfilled result re-executed'); };
  const dispose = player.subscribe(() => completed);

  try {
    player.setVolume(.25);
    dispose();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(errors, []);
  } finally {
    player.destroy();
  }
});

test('a shadowed promise method cannot hide a subscription failure from the error handler', async () => {
  const failure = new Error('listener failed');
  const errors = [];
  const { player } = setup(undefined, { onListenerError: error => errors.push(error) });
  const dispose = player.subscribe(() => {
    const result = Promise.reject(failure);
    result.then = null;
    return result;
  });
  try {
    player.setVolume(.25);
    dispose();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(errors, [failure]);
  } finally {
    player.destroy();
  }
});

test('a nested thenable reports once even when the error handler also rejects', async () => {
  const failure = new Error('nested rejection');
  const errors = [];
  const { player } = setup(undefined, {
    onListenerError(error) {
      errors.push(error);
      return Promise.reject(new Error('reporter failed'));
    }
  });
  let reads = 0;
  const dispose = player.subscribe(() => ({
    get then() {
      reads++;
      return resolve => resolve(Promise.reject(failure));
    }
  }));
  try {
    player.setVolume(.25);
    dispose();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reads, 1);
    assert.deepEqual(errors, [failure]);
  } finally {
    player.destroy();
  }
});
