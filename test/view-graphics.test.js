import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateWaveformBarHeights } from '../src/view-graphics.js';

test('relative waveform fills the view for quiet tracks without changing PCM peaks',()=>{
  const peaks=Object.freeze([0,.05,.1,.2]);
  assert.deepEqual(calculateWaveformBarHeights(peaks,'relative'),[6,23.5,47,94]);
  assert.deepEqual(calculateWaveformBarHeights(peaks,'absolute'),[6,6,9.4,18.8]);
  assert.deepEqual(peaks,[0,.05,.1,.2]);
  assert.deepEqual(calculateWaveformBarHeights([0,.25,.5,1],'relative'),[6,23.5,47,94]);
  assert.deepEqual(calculateWaveformBarHeights([0,.25,.5,1],'absolute'),[6,23.5,47,94]);
});

test('silence remains at the floor and tiny nonzero peaks stay finite',()=>{
  for(const scale of ['relative','absolute']){
    assert.deepEqual(calculateWaveformBarHeights([0,0,0],scale),[6,6,6]);
  }
  assert.deepEqual(calculateWaveformBarHeights([0,Number.MIN_VALUE,Number.MIN_VALUE*2],'relative'),[6,47,94]);
  assert.deepEqual(calculateWaveformBarHeights([Number.MIN_VALUE],'absolute'),[6]);
  assert.deepEqual(calculateWaveformBarHeights([.0001],'relative'),[94]);
});

test('both scales aggregate the same temporal bins and preserve the strongest peak',()=>{
  const peaks=Array.from({length:512},(_,i)=>i===511?.5:i===6?.25:0);
  const relative=calculateWaveformBarHeights(peaks,'relative');
  const absolute=calculateWaveformBarHeights(peaks,'absolute');
  assert.equal(relative.length,80);
  assert.equal(absolute.length,80);
  assert.equal(relative[0],6);
  assert.equal(relative[1],47);
  assert.equal(relative[79],94);
  assert.equal(absolute[1],23.5);
  assert.equal(absolute[79],47);
  assert.equal(relative.filter(h=>h!==6).length,2);
  assert.equal(absolute.filter(h=>h!==6).length,2);
});
