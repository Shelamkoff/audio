import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PlaybackOrder } from '../src/playback-order.js';

const ids = ['a', 'b', 'c', 'd'];
const order = (values = ids) => new PlaybackOrder(values, () => 0);

test('canonical traversal and repeat boundaries', () => {
  const o = order();
  assert.equal(o.adjacent('a', -1, 'off'), null);
  assert.equal(o.adjacent('a', -1, 'all'), 'd');
  assert.equal(o.adjacent('b', 1, 'one'), 'c');
  assert.equal(o.adjacent('d', 1, 'off'), null);
  assert.equal(o.adjacent('d', 1, 'all'), 'a');
  assert.equal(o.afterEnd('b', 'one'), 'b');
  assert.equal(o.afterEnd('d', 'off'), null);
});
test('empty and single item have no manual neighbors', () => {
  for (const repeat of ['off', 'one', 'all']) {
    assert.equal(order([]).adjacent(null, 1, repeat), null);
    assert.equal(order(['a']).adjacent('a', 1, repeat), null);
    assert.equal(order(['a']).adjacent('a', -1, repeat), null);
  }
  assert.equal(order(['a']).afterEnd('a', 'all'), 'a');
  assert.equal(order(['a']).afterEnd('a', 'one'), 'a');
  assert.equal(order(['a']).afterEnd('a', 'off'), null);
  assert.equal(order([]).afterEnd(null, 'all'), null);
});
test('shuffle starts at selected ID and keeps a stable reversible sequence', () => {
  const o = order();
  o.setShuffle(true, 'b');
  assert.deepEqual(o.ids, ['b', 'c', 'd', 'a']);
  assert.equal(o.adjacent('b', 1, 'off'), 'c');
  assert.equal(o.adjacent('c', -1, 'off'), 'b');
  o.setShuffle(true, 'c');
  assert.deepEqual(o.ids, ['b', 'c', 'd', 'a']);
  o.setShuffle(false, 'c');
  assert.deepEqual(o.ids, ids);
});
test('shuffled replacement preserves surviving order and randomizes new entries', () => {
  const o = order();
  o.setShuffle(true, 'b');
  o.replace(['a', 'd', 'b', 'e', 'f'], 'b', true);
  assert.deepEqual(o.ids, ['b', 'd', 'a', 'f', 'e']);
  o.replace(['e', 'a', 'f'], 'e', false);
  assert.deepEqual(o.ids, ['e', 'a', 'f']);
  o.replace([], null, false);
  assert.deepEqual(o.ids, []);
  o.replace(['z', 'y'], 'z', false);
  assert.deepEqual(o.ids, ['z', 'y']);
  o.setShuffle(false, 'z');
  assert.deepEqual(o.ids, ['z', 'y']);
});
test('canonical replacement adopts input order; external data cannot mutate traversal', () => {
  const input = [...ids];
  const o = order(input);
  input.reverse();
  assert.deepEqual(o.ids, ids);
  assert.throws(() => o.ids.push('x'), TypeError);
  o.replace(input, 'b', true);
  assert.deepEqual(o.ids, ['d', 'c', 'b', 'a']);
});
test('shuffle membership invariant across many replacements', () => {
  let seed = 7;
  const rng = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const o = new PlaybackOrder(ids, rng);
  o.setShuffle(true, 'a');
  for (let i = 0; i < 500; i++) {
    const values = Array.from({length: 12}, (_, j) => String(j)).filter(() => rng() > .4);
    o.replace(values, values[0] ?? null, false);
    assert.deepEqual([...o.ids].sort(), [...values].sort());
    assert.equal(o.ids[0] ?? null, values[0] ?? null);
  }
});

test('equivalent ID sequences retain traversal identity except when a new selection must lead shuffle', () => {
  const o=order();
  const canonical=o.ids;
  o.replace([...ids],'b',true);
  assert.equal(o.ids,canonical);
  o.setShuffle(true,'b');const shuffled=o.ids;
  o.replace([...ids],'b',true);
  assert.equal(o.ids,shuffled);
  o.replace([...ids],'a',false);
  assert.deepEqual(o.ids,['a','b','c','d']);
  assert.equal(o.adjacent('a',1,'off'),'b');
  const reordered=o.ids;
  o.replace([...ids],'a',false);
  assert.equal(o.ids,reordered);
});
