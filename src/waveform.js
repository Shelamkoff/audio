/** Maximum supported number of uniformly spaced peak bins. */
const maxBins = 512;
/** @type {WeakSet<readonly number[]>} */
const canonicalPeaks = new WeakSet();
const typedArrayPrototype = Object.getPrototypeOf(Float32Array.prototype);
const typedArrayTag = Object.getOwnPropertyDescriptor(typedArrayPrototype,Symbol.toStringTag)?.get;
const typedArrayLength = Object.getOwnPropertyDescriptor(typedArrayPrototype,'length')?.get;

/**
 * Copy and validate precomputed absolute PCM peaks (0..1).
 * @param {readonly number[]} values
 * @returns {readonly number[]}
 */
export function normalizeWaveform(values) {
  if (!Array.isArray(values)) throw new TypeError('Expected 1–512 waveform peaks');
  if (canonicalPeaks.has(values)) return values;
  const length = values.length;
  if (!Number.isSafeInteger(length) || length < 1 || length > maxBins) throw new TypeError('Expected 1–512 waveform peaks');
  /** @type {number[]} */
  const peaks = [];
  for (let i = 0; i < length; i++) {
    if (!Object.prototype.hasOwnProperty.call(values, i)) throw new TypeError('Invalid waveform peak');
    const value = values[i];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) throw new TypeError('Invalid waveform peak');
    peaks.push(value);
  }
  if (values.length !== length) throw new TypeError('Waveform length changed during normalization');
  const result=Object.freeze(peaks);canonicalPeaks.add(result);return result;
}

/**
 * Calculate absolute peaks across equal time bins and all PCM channels.
 * Channels have equal nonzero lengths. Overshoot is clipped to 1; silence is 0.
 * Does not fetch, decode, normalize gain, or retain the input samples.
 * @param {readonly Float32Array[]} channels
 * @param {number} [bins]
 * @returns {readonly number[]}
 */
export function createWaveformPeaks(channels, bins = 96) {
  if (!Number.isSafeInteger(bins) || bins < 1 || bins > maxBins) throw new TypeError('Expected 1–512 waveform bins');
  if (!Array.isArray(channels)) throw new TypeError('Expected PCM channels');
  const channelCount = channels.length;
  if(!Number.isSafeInteger(channelCount)||channelCount<1||channelCount>0xffffffff)throw new TypeError('Expected PCM channels');
  /** @type {Float32Array[]} */
  const inputs = [];
  let length = 0;
  for (let i = 0; i < channelCount; i++) {
    if(!Object.prototype.hasOwnProperty.call(channels,i))throw new TypeError('Expected equal-length Float32Array channels');
    const channel = channels[i];
    if (!channel || typedArrayTag?.call(channel) !== 'Float32Array') throw new TypeError('Expected equal-length Float32Array channels');
    const samples = typedArrayLength?.call(channel);
    if (typeof samples !== 'number' || samples === 0 || (i > 0 && samples !== length)) throw new TypeError('Expected equal-length Float32Array channels');
    length = samples;
    inputs.push(channel);
  }
  if (channels.length !== channelCount) throw new TypeError('PCM channel count changed during validation');
  const count = Math.min(bins, length);
  const peaks = new Array(count).fill(0);
  for (const channel of inputs) {
    if (typedArrayLength?.call(channel) !== length) throw new TypeError('PCM channel length changed during validation');
    for (let i = 0; i < count; i++) {
      const end = Math.floor((i + 1) * length / count);
      let peak = peaks[i];
      for (let j = Math.floor(i * length / count); j < end; j++) {
        const sample = channel[j];
        if (typeof sample !== 'number' || !Number.isFinite(sample)) throw new TypeError('Invalid PCM sample');
        peak = Math.max(peak, Math.abs(sample));
      }
      peaks[i] = Math.min(1, peak);
    }
  }
  return Object.freeze(peaks);
}
