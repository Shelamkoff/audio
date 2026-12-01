/** Maximum supported number of uniformly spaced peak bins. */
const maxBins = 512;

/**
 * Copy and validate precomputed absolute PCM peaks (0..1).
 * @param {readonly number[]} values
 * @returns {readonly number[]}
 */
export function normalizeWaveform(values) {
  if (!Array.isArray(values) || values.length < 1 || values.length > maxBins) throw new TypeError('Expected 1–512 waveform peaks');
  /** @type {number[]} */
  const peaks = [];
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (!Object.hasOwn(values, i) || typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) throw new TypeError('Invalid waveform peak');
    peaks.push(value);
  }
  return Object.freeze(peaks);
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
  if (!Array.isArray(channels) || channels.length === 0) throw new TypeError('Expected PCM channels');
  const length = channels[0]?.length ?? 0;
  if (length === 0) throw new TypeError('Expected nonempty PCM channels');
  for (const channel of channels) {
    if (!ArrayBuffer.isView(channel) || Object.prototype.toString.call(channel) !== '[object Float32Array]' || !('length' in channel) || channel.length !== length) throw new TypeError('Expected equal-length Float32Array channels');
  }
  const count = Math.min(bins, length);
  const peaks = new Array(count).fill(0);
  for (const channel of channels) {
    for (let i = 0; i < count; i++) {
      const end = Math.floor((i + 1) * length / count);
      let peak = peaks[i];
      for (let j = Math.floor(i * length / count); j < end; j++) {
        const sample = channel[j];
        if (!Number.isFinite(sample)) throw new TypeError('Invalid PCM sample');
        peak = Math.max(peak, Math.abs(sample));
      }
      peaks[i] = Math.min(1, peak);
    }
  }
  return Object.freeze(peaks);
}
