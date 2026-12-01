import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AudioPlayer } from '../src/player.js';
import { Playlist } from '../src/playlist.js';

const list = (...ids) => new Playlist(ids.map(id => ({ id, src: "/" + id + ".wav" })));
const ranges = (...pairs) => ({ length: pairs.length, start: i => pairs[i][0], end: i => pairs[i][1] });
class Media extends EventTarget {
  src = ''; preload = ''; loop = false; paused = true; ended = false; readyState = 0;
  currentTime = 0; duration = NaN; buffered = ranges(); seekable = ranges(); seeking = false;
  volume = 1; muted = false; playbackRate = 1; defaultPlaybackRate = 1; error = null;
  loads = 0; plays = [];
  load() { this.loads++; this.paused = true; this.ended = false; this.currentTime = 0; this.duration = NaN; this.readyState = 0; this.error = null; this.seekable = ranges(); this.buffered = ranges(); }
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
  media.error = { code: 2 }; media.fire('error');
  await assert.rejects(p, { name: 'NetworkError' });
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
