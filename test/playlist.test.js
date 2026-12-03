import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Playlist, createTrack } from '../src/index.js';

const track = (id, src = '/audio.mp3') => ({ id, src });
const ids = p => [...p].map(t => t.id);

test('empty playlist has no selected entry', () => {
  const p = new Playlist();
  assert.equal(p.length, 0);
  assert.equal(p.at(0), null);
  assert.equal(p.get('missing'), null);
  assert.equal(p.indexOf('missing'), -1);
  assert.deepEqual(ids(p), []);
});
test('same source may have multiple distinct occurrence IDs', () => {
  const p = new Playlist([track('a'), track('b')]);
  assert.equal(p.length, 2);
  assert.equal(p.at(1), p.get('b'));
  assert.equal(p.indexOf('b'), 1);
  assert.throws(() => new Playlist([track('a'), track('a', '/other')]), TypeError);
});
test('canonical track is immutable, ignores unknown fields and does not mutate input', () => {
  const input = { ...track('a'), title: '<b>Title</b>', extra: {} };
  const t = createTrack(input);
  assert.deepEqual(t, { ...track('a'), title: '<b>Title</b>' });
  input.title = 'changed';
  assert.equal(t.title, '<b>Title</b>');
  assert.throws(() => { t.title = 'changed'; }, TypeError);
});
test('playlist isolates caller arrays and objects and exposes readonly data', () => {
  const source = [track('a')];
  const p = new Playlist(source);
  source[0].src = '/changed';
  source.push(track('b'));
  assert.equal(p.length, 1);
  assert.equal(p.at(0).src, '/audio.mp3');
  assert.throws(() => p.tracks.push(track('x')), TypeError);
  assert.throws(() => { p.at(0).id = 'changed'; }, TypeError);
  assert.throws(() => { p.tracks = []; }, TypeError);
});
test('validates required fields and optional metadata', () => {
  for (const invalid of [null, [], {}, { id: '', src: '/a' }, track(' a'), track('a\n'), { id: 1, src: '/a' }, { id: 'a', src: 1 }, { ...track('a'), title: null }, { ...track('a'), artist: [] }, Object.create(track('a'))]) {
    assert.throws(() => createTrack(invalid), TypeError);
  }
  assert.deepEqual(createTrack({ ...track('a'), title: '', album: undefined }), { ...track('a'), title: '' });
});
test('allows relative, HTTP(S), protocol-relative and blob URLs', () => {
  for (const src of ['/a.mp3', './a.mp3', 'https://example.test/a', 'http://example.test/a', '//example.test/a', 'blob:https://example.test/abc']) {
    assert.equal(createTrack(track('a', src)).src, src);
  }
  assert.equal(createTrack(track('a', ' /a.mp3 ')).src, '/a.mp3');
});
test('rejects unsafe, malformed, credentialed and control-character URLs', () => {
  for (const src of ['', ' ', 'javascript:alert(1)', 'java\tscript:alert(1)', 'data:audio/wav;base64,AAAA', 'file:///a', 'ftp://example.test/a', 'https://[bad', 'https://user:pass@example.test/a', '\n/a', '/a\u0000', '/a\u007f']) {
    assert.throws(() => createTrack(track('a', src)), TypeError, src);
  }
  assert.throws(() => createTrack({ ...track('a'), artwork: 'javascript:alert(1)' }), TypeError);
});
test('rejects sparse arrays and invalid query arguments', () => {
  assert.throws(() => new Playlist(Array(2)), TypeError);
  assert.throws(() => new Playlist('abc'), TypeError);
  const p = new Playlist([track('a')]);
  for (const index of [-1, 0.5, NaN, Infinity, '0', Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => p.at(index), TypeError);
  assert.equal(p.at(Number.MAX_SAFE_INTEGER), null);
  assert.throws(() => p.get(''), TypeError);
  assert.throws(() => p.indexOf(1), TypeError);
});
test('insertion/removal/move/update are immutable and final-index based', () => {
  const original = new Playlist([track('a'), track('b'), track('c')]);
  const added = original.withInsertedTrack(1, track('d'));
  const moved = added.withMovedTrack('a', 3);
  const back = moved.withMovedTrack('a', 0);
  const updated = back.withUpdatedTrack({ ...track('b'), title: 'new' });
  const removed = updated.withoutTrack('d');
  assert.deepEqual(ids(original), ['a', 'b', 'c']);
  assert.deepEqual(ids(added), ['a', 'd', 'b', 'c']);
  assert.deepEqual(ids(moved), ['d', 'b', 'c', 'a']);
  assert.deepEqual(ids(back), ids(added));
  assert.deepEqual(ids(removed), ids(original));
  assert.equal(updated.get('b').title, 'new');
  assert.equal(original.get('b').title, undefined);
  assert.deepEqual(ids(original.withoutTrack('a').withoutTrack('b').withoutTrack('c')), []);
  assert.deepEqual(ids(new Playlist().withInsertedTrack(0, track('a'))), ['a']);
});
test('invalid mutations fail atomically', () => {
  const p = new Playlist([track('a'), track('b')]);
  assert.throws(() => p.withInsertedTrack(3, track('c')), RangeError);
  assert.throws(() => p.withInsertedTrack(1, track('a')), TypeError);
  assert.throws(() => p.withInsertedTrack(-1, track('c')), TypeError);
  assert.throws(() => p.withMovedTrack('a', 2), RangeError);
  assert.throws(() => p.withMovedTrack('missing', 0), RangeError);
  assert.throws(() => p.withoutTrack('missing'), RangeError);
  assert.throws(() => p.withUpdatedTrack(track('missing')), RangeError);
  assert.throws(() => p.withUpdatedTrack(track('a', 'javascript:1')), TypeError);
  assert.deepEqual(ids(p), ['a', 'b']);
});
test('deterministic randomized edits agree with a simple array oracle', () => {
  let seed = 0x12345678;
  const random = n => Math.floor((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296 * n);
  let p = new Playlist();
  const oracle = [];
  for (let i = 0; i < 1000; i++) {
    const op = oracle.length === 0 ? 0 : random(4);
    const index = random(oracle.length || 1);
    if (op === 0) {
      const pos = random(oracle.length + 1);
      p = p.withInsertedTrack(pos, track(String(i)));
      oracle.splice(pos, 0, String(i));
    } else if (op === 1) {
      p = p.withoutTrack(oracle[index]);
      oracle.splice(index, 1);
    } else if (op === 2) {
      const dest = random(oracle.length);
      p = p.withMovedTrack(oracle[index], dest);
      oracle.splice(dest, 0, oracle.splice(index, 1)[0]);
    } else {
      p = p.withUpdatedTrack({ ...track(oracle[index]), title: String(i) });
    }
    assert.deepEqual(ids(p), oracle);
    oracle.forEach((id, j) => assert.equal(p.indexOf(id), j));
  }
});
test('out-of-range and missing queries do not read inherited array properties', () => {
  const p = new Playlist([track('a')]);
  Object.defineProperty(Array.prototype, '100000', { value: track('inherited'), configurable: true });
  Object.defineProperty(Array.prototype, '-1', { value: track('inherited'), configurable: true });
  try {
    assert.equal(p.at(100000), null);
    assert.equal(p.get('missing'), null);
  } finally {
    delete Array.prototype['100000'];
    delete Array.prototype['-1'];
  }
});

test('updating the same canonical record is an allocation-free no-op', () => {
  const p = new Playlist([track('a'), track('b')]);
  assert.equal(p.withUpdatedTrack(p.get('a')), p);
  assert.equal(p.withUpdatedTrack(p.get('b')), p);
  // A distinct record, even with equal fields, remains an explicit edit.
  const next = p.withUpdatedTrack({ ...p.get('a') });
  assert.notEqual(next, p);
  assert.notEqual(next.get('a'), p.get('a'));
  assert.equal(next.get('b'), p.get('b'));
});

test('metadata edits preserve the immutable ID index without rebuilding it', () => {
  const original = new Playlist(Array.from({ length: 10000 }, (_, i) => track(String(i))));
  const set = Map.prototype.set;
  let indexWrites = 0;
  let updated;
  try {
    Map.prototype.set = function (...args) {
      indexWrites++;
      return set.apply(this, args);
    };
    updated = original.withUpdatedTrack({ ...original.get('5000'), title: 'Updated', waveform: [.1, .7] });
  } finally {
    Map.prototype.set = set;
  }
  assert.equal(indexWrites, 0);
  assert.equal(updated.length, original.length);
  assert.equal(updated.indexOf('5000'), 5000);
  assert.equal(updated.get('5000').title, 'Updated');
  assert.equal(original.get('5000').title, undefined);
  assert.notEqual(updated.tracks, original.tracks);
  assert.ok(Object.isFrozen(updated) && Object.isFrozen(updated.tracks));
  assert.throws(() => { updated.tracks[0] = track('bad'); }, TypeError);
  for (let i = 0; i < original.length; i++) {
    assert.equal(updated.indexOf(String(i)), i);
    if (i !== 5000) assert.equal(updated.at(i), original.at(i));
  }
  // Structural edits must create an independent index, including when
  // both branches originated from the shared-index metadata edit.
  const moved = updated.withMovedTrack('5000', 0);
  const removed = original.withoutTrack('5000');
  const inserted = updated.withInsertedTrack(1, track('new'));
  assert.equal(moved.indexOf('5000'), 0);
  assert.equal(removed.indexOf('5000'), -1);
  assert.equal(removed.indexOf('5001'), 5000);
  assert.equal(inserted.indexOf('new'), 1);
  assert.equal(inserted.indexOf('5000'), 5001);
  assert.equal(original.indexOf('5000'), 5000);
  assert.equal(updated.indexOf('5000'), 5000);
  assert.equal(updated.indexOf('new'), -1);
});

test('playlist normalization rejects a changing input length without visiting appended records',()=>{
  let extraReads=0;
  const growing=[track('a')];
  Object.defineProperty(growing,0,{get(){
    Object.defineProperty(growing,1,{configurable:true,get(){
      extraReads++;growing.length=1;return track('b');
    }});
    return track('a');
  }});
  assert.throws(()=>new Playlist(growing),TypeError);
  assert.equal(extraReads,0);
  const shrinking=[track('a'),track('b')];
  Object.defineProperty(shrinking,0,{get(){shrinking.length=1;return track('a');}});
  assert.throws(()=>new Playlist(shrinking),TypeError);
});

test('playlist length is a valid fixed array length rather than an arbitrary proxy value',()=>{
  for(const length of [NaN,Infinity,-1,.5,'1',2**32]){
    const array=new Proxy([],{get(target,key,receiver){return key==='length'?length:Reflect.get(target,key,receiver);}});
    assert.throws(()=>new Playlist(array),TypeError);
  }
  let reads=0;
  const input=new Proxy([track('a'),track('b'),track('c')],{get(target,key,receiver){
    if(key==='length')reads++;
    return Reflect.get(target,key,receiver);
  }});
  assert.deepEqual(ids(new Playlist(input)),['a','b','c']);
  assert.equal(reads,2);
});
