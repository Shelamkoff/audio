import { normalizeWaveform } from './waveform.js';

/**
 * @typedef {{id:string, src:string, title?:string|undefined, artist?:string|undefined, album?:string|undefined, artwork?:string|undefined, waveform?:readonly number[]|undefined}} TrackInput
 * @typedef {Readonly<TrackInput>} Track
 */

/** @type {WeakSet<Track>} */
const canonicalTracks = new WeakSet();
const validationBase = 'https://audio.invalid/';
const controls = /[\u0000-\u001f\u007f]/u;

/** @param {unknown} id @returns {asserts id is string} */
function validateId(id) {
  if (typeof id !== 'string' || id.length === 0 || id.trim() !== id || controls.test(id)) {
    throw new TypeError('Expected a nonempty track ID without surrounding whitespace or controls');
  }
}

/** @param {unknown} index @returns {asserts index is number} */
function validateIndex(index) {
  if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) {
    throw new TypeError('Expected a nonnegative safe integer index');
  }
}

/**
 * Validate against a known base without replacing the input's relative URL.
 * The browser controller must validate again against its actual document base.
 * @param {unknown} input
 * @param {string} [base]
 * @returns {string}
 */
export function resolveMediaUrl(input, base = validationBase) {
  if (typeof input !== 'string' || controls.test(input) || input.trim() === '') {
    throw new TypeError('Expected a nonempty media URL without control characters');
  }
  let parsed;
  try {
    parsed = new URL(input.trim(), base);
  } catch {
    throw new TypeError('Invalid media URL');
  }
  if (!['http:', 'https:', 'blob:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new TypeError('Unsupported media URL or embedded credentials');
  }
  return parsed.href;
}

/**
 * Normalize a track into an independent immutable record.
 * @param {TrackInput} input
 * @returns {Track}
 */
export function createTrack(input) {
  if (typeof input !== 'object' || input === null || Array.isArray(input) ||
      !Object.prototype.hasOwnProperty.call(input, 'id') || !Object.prototype.hasOwnProperty.call(input, 'src')) {
    throw new TypeError('Expected a track record with own id and src properties');
  }
  if (canonicalTracks.has(input)) return input;
  const { id, src } = input;
  validateId(id);
  resolveMediaUrl(src);
  /** @type {TrackInput} */
  const track = { id, src: src.trim() };
  for (const key of /** @type {const} */ (['title', 'artist', 'album', 'artwork'])) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue;
    const value = input[key];
    if (value === undefined) continue;
    if (typeof value !== 'string') throw new TypeError('Expected ' + key + ' to be a string');
    if (key === 'artwork') {
      resolveMediaUrl(value);
      track.artwork = value.trim();
    } else {
      track[key] = value;
    }
  }
  if (Object.prototype.hasOwnProperty.call(input, 'waveform')) {
    const values = input.waveform;
    if (values !== undefined) track.waveform = normalizeWaveform(values);
  }
  const result = Object.freeze(track);
  canonicalTracks.add(result);
  return result;
}

/** Immutable canonical ordering of unique track occurrences. */
export class Playlist {
  /** @type {readonly Track[]} */
  #tracks;
  /** @type {Map<string, number>} */
  #index;

  /** @param {readonly TrackInput[]} [tracks] */
  constructor(tracks = []) {
    if (!Array.isArray(tracks)) throw new TypeError('Expected an array of tracks');
    // Accessors can mutate the input while tracks are normalized. Bound
    // iteration by the original array length and reject a changed shape.
    const length=tracks.length;
    if(!Number.isSafeInteger(length)||length<0||length>0xffffffff)throw new TypeError('Invalid playlist length');
    /** @type {Track[]} */
    const copy = [];
    /** @type {Map<string, number>} */
    const index = new Map();
    for (let i = 0; i < length; i++) {
      if (!Object.prototype.hasOwnProperty.call(tracks, i)) throw new TypeError('Playlist cannot contain holes');
      const track = createTrack(tracks[i]);
      if (index.has(track.id)) throw new TypeError('Duplicate track ID');
      index.set(track.id, i);
      copy.push(track);
    }
    if(tracks.length!==length)throw new TypeError('Playlist length changed during normalization');
    this.#tracks = Object.freeze(copy);
    this.#index = index;
    Object.freeze(this);
  }

  get tracks() { return this.#tracks; }
  get length() { return this.#tracks.length; }

  /** @param {number} index @returns {Track|null} */
  at(index) {
    validateIndex(index);
    return index >= this.length ? null : this.#tracks[index] ?? null;
  }

  /** @param {string} id @returns {number} */
  indexOf(id) {
    validateId(id);
    return this.#index.get(id) ?? -1;
  }

  /** @param {string} id @returns {Track|null} */
  get(id) {
    const index = this.indexOf(id);
    return index === -1 ? null : this.#tracks[index] ?? null;
  }

  [Symbol.iterator]() { return this.#tracks[Symbol.iterator](); }

  /** @param {string} id @returns {number} */
  #requireIndex(id) {
    const index = this.indexOf(id);
    if (index === -1) throw new RangeError('Track ID is not in the playlist');
    return index;
  }

  /** @param {number} index @param {TrackInput} track @returns {Playlist} */
  withInsertedTrack(index, track) {
    validateIndex(index);
    if (index > this.length) throw new RangeError('Insertion index is out of range');
    const copy = [...this.#tracks];
    copy.splice(index, 0, createTrack(track));
    return new Playlist(copy);
  }

  /** @param {string} id @returns {Playlist} */
  withoutTrack(id) {
    const index = this.#requireIndex(id);
    const copy = [...this.#tracks];
    copy.splice(index, 1);
    return new Playlist(copy);
  }

  /** @param {string} id @param {number} index @returns {Playlist} */
  withMovedTrack(id, index) {
    validateIndex(index);
    if (index >= this.length) throw new RangeError('Destination index is out of range');
    const from = this.#requireIndex(id);
    if (from === index) return this;
    const copy = [...this.#tracks];
    const track = copy[from];
    if (track === undefined) throw new Error('Invalid playlist index invariant');
    copy.splice(from, 1);
    copy.splice(index, 0, track);
    return new Playlist(copy);
  }

  /** @param {TrackInput} track @returns {Playlist} */
  withUpdatedTrack(track) {
    const normalized = createTrack(track);
    const index = this.#requireIndex(normalized.id);
    if (this.#tracks[index] === normalized) return this;
    const copy = [...this.#tracks];
    copy[index] = normalized;
    // The occurrence IDs and their positions are unchanged. The private
    // index is never mutated after construction, so snapshots can share it.
    // Allocate an ordinary branded instance without exposing a trusted
    // constructor path or copying/validating every unaffected track again.
    const next = new Playlist();
    next.#tracks = Object.freeze(copy);
    next.#index = this.#index;
    return next;
  }
}
