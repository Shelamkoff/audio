import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Playlist, createTrack, createWaveformPeaks } from '../src/index.js';

test('waveform uses absolute channel peaks in consecutive bins', () => {
  const left = Float32Array.of(0, -.5, .25, 0, .125, 0, -.75, 0);
  const right = Float32Array.of(.25, 0, -.5, .125, 0, 0, 0, 1);
  assert.deepEqual(createWaveformPeaks([left, right], 4), [.5, .5, .125, 1]);
});
test('waveform handles short and silent recordings and clips overshoot', () => {
  assert.deepEqual(createWaveformPeaks([Float32Array.of(0, 2, -2)], 96), [0, 1, 1]);
  assert.deepEqual(createWaveformPeaks([new Float32Array(10)], 3), [0, 0, 0]);
  assert.deepEqual(createWaveformPeaks([Float32Array.of(0, 0, 0, 0, 1)], 2), [0, 1]);
});
test('PCM helper rejects invalid channels, sample values and bin counts', () => {
  for (const channels of [[], [new Float32Array()], [Float32Array.of(0), Float32Array.of(0, 1)], [[0]], [Float32Array.of(NaN)], [Float32Array.of(Infinity)]]) {
    assert.throws(() => createWaveformPeaks(channels), TypeError);
  }
  for (const count of [0, 513, 1.5, NaN, '4']) assert.throws(() => createWaveformPeaks([Float32Array.of(0)], count), TypeError);
});
test('track waveform is copied, deeply immutable and survives playlist edits', () => {
  const peaks = [0, .5, 1];
  const track = createTrack({id:'a',src:'/a.wav',waveform:peaks});
  peaks[1] = 0;
  assert.deepEqual(track.waveform,[0,.5,1]);
  assert.throws(() => { track.waveform[1]=0; }, TypeError);
  const p = new Playlist([track,{id:'b',src:'/b.wav'}]);
  assert.equal(p.get('a'),track);
  assert.equal(p.withMovedTrack('a',1).get('a'),track);
  assert.equal(p.get('b').waveform,undefined);
});
test('track waveform rejects malformed values before playlist publication', () => {
  for (const waveform of [[], Array(2), [NaN], [-.1], [1.01], [Infinity], ['0'], null, new Float32Array(2), new Array(513).fill(0)]) {
    assert.throws(() => createTrack({id:'a',src:'/a.wav',waveform}), TypeError);
  }
});

test('waveform rejects arrays whose length changes during normalization', () => {
  for(const length of [1,2]) {
    const waveform=Array(length).fill(.5);
    Object.defineProperty(waveform,0,{get(){
      waveform.length=length===1?513:1;
      if(length===1)waveform.fill(.5,1);
      return .5;
    }});
    assert.throws(()=>createTrack({id:'a',src:'/a.wav',waveform}),TypeError);
  }
});

test('PCM validation uses the real typed-array brand and sample length', () => {
  const wrong=Int32Array.of(1);
  Object.defineProperty(wrong,Symbol.toStringTag,{value:'Float32Array'});
  assert.throws(()=>createWaveformPeaks([wrong]),TypeError);
  const genuine=Float32Array.of(.25,.75);
  Object.defineProperties(genuine,{[Symbol.toStringTag]:{value:'Other'},length:{value:1}});
  assert.deepEqual(createWaveformPeaks([genuine],2),[.25,.75]);
});
