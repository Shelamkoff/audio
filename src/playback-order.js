/** @typedef {'off'|'one'|'all'} RepeatMode */

/**
 * Internal traversal model. IDs originate from the validated Playlist.
 * Selection is owned by the controller, not duplicated here.
 */
export class PlaybackOrder {
  /** @type {readonly string[]} */
  #canonical;
  /** @type {readonly string[]} */
  #ids;
  /** @type {Map<string, number>} */
  #index = new Map();
  #shuffle = false;
  /** @type {() => number} */
  #random;

  /** @param {readonly string[]} ids @param {() => number} [random] */
  constructor(ids, random = Math.random) {
    this.#canonical = Object.freeze([...ids]);
    this.#ids = this.#canonical;
    this.#reindex();
    this.#random = random;
  }

  #reindex() {
    this.#index = new Map(this.#ids.map((id, index) => [id, index]));
  }

  get ids() { return this.#ids; }
  get shuffle() { return this.#shuffle; }

  /** @param {readonly string[]} values */
  #permutation(values) {
    const result = [...values];
    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.floor(this.#random() * (i + 1));
      const a = result[i];
      const b = result[j];
      if (a === undefined || b === undefined) throw new RangeError('Invalid random value');
      result[i] = b;
      result[j] = a;
    }
    return result;
  }

  /** @param {boolean} enabled @param {string|null} selected */
  setShuffle(enabled, selected) {
    if (enabled === this.#shuffle) return;
    const rest = enabled ? this.#permutation(this.#canonical.filter(id => id !== selected)) : null;
    this.#ids = rest === null ? this.#canonical : Object.freeze(selected === null ? rest : [selected, ...rest]);
    this.#reindex();
    this.#shuffle = enabled;
  }

  /** @param {readonly string[]} ids @param {string|null} selected @param {boolean} retained */
  replace(ids, selected, retained) {
    // Metadata-only edits do not change either traversal sequence. A replaced
    // selected source can still require moving the new selection to the front.
    if(ids.length===this.#canonical.length && ids.every((id,index)=>id===this.#canonical[index]) &&
      (!this.#shuffle || retained || selected===null || this.#ids[0]===selected))return;
    const canonical = Object.freeze([...ids]);
    if (!this.#shuffle) {
      this.#canonical = canonical;
      this.#ids = canonical;
      this.#reindex();
      return;
    }
    const membership = new Set(canonical);
    const survivors = this.#ids.filter(id => membership.has(id));
    const existing = new Set(survivors);
    const next = [...survivors, ...this.#permutation(canonical.filter(id => !existing.has(id)))];
    if (!retained && selected !== null) {
      const index = next.indexOf(selected);
      if (index >= 0) next.splice(index, 1);
      next.unshift(selected);
    }
    this.#canonical = canonical;
    this.#ids = Object.freeze(next);
    this.#reindex();
  }

  /** @param {string|null} selected @param {1|-1} direction @param {RepeatMode} repeat @returns {string|null} */
  adjacent(selected, direction, repeat) {
    if (selected === null || this.#ids.length < 2) return null;
    const index = this.#index.get(selected);
    if (index === undefined) return null;
    const target = index + direction;
    if (target >= 0 && target < this.#ids.length) return this.#ids[target] ?? null;
    if (repeat !== 'all') return null;
    return this.#ids[(target + this.#ids.length) % this.#ids.length] ?? null;
  }

  /** @param {string|null} selected @param {RepeatMode} repeat @returns {string|null} */
  afterEnd(selected, repeat) {
    if (selected === null || !this.#index.has(selected)) return null;
    if (repeat === 'one' || (repeat === 'all' && this.#ids.length === 1)) return selected;
    return this.adjacent(selected, 1, repeat);
  }
}
