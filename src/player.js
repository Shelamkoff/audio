import { Playlist, createTrack, resolveMediaUrl } from './playlist.js';
import { PlaybackOrder } from './playback-order.js';

/** @typedef {import('./playlist.js').Track} Track */
/** @typedef {import('./playback-order.js').RepeatMode} RepeatMode */
/** @typedef {'empty'|'loading'|'ready'|'playing'|'paused'|'ended'|'error'|'destroyed'} PlaybackStatus */
/** @typedef {Readonly<{start:number,end:number}>} TimeRange */
/** @typedef {Readonly<{code:'aborted'|'network'|'decode'|'unsupported'|'not-allowed'|'unknown',message:string,recoverable:boolean}>} PlaybackFailure */
/** @typedef {{playlist?:Playlist,preload?:'none'|'metadata'|'auto',volume?:number,muted?:boolean,playbackRate?:number,repeat?:RepeatMode,shuffle?:boolean,onListenerError?:(this:void,error:unknown)=>void}} AudioPlayerOptions */
/** @typedef {Readonly<{playlist:Playlist,currentTrack:Track|null,currentSource:string|null,currentArtwork:string|null,currentIndex:number,status:PlaybackStatus,currentTime:number,duration:number|null,isLive:boolean,buffered:readonly TimeRange[],seekable:readonly TimeRange[],buffering:boolean,seeking:boolean,scrubTime:number|null,playPending:boolean,volume:number,muted:boolean,playbackRate:number,repeat:RepeatMode,shuffle:boolean,canNext:boolean,canPrevious:boolean,error:PlaybackFailure|null}>} PlayerState */
/** @typedef {(this:void,state:PlayerState)=>void} Listener */
/** @typedef {{settle:((error?:PlaybackFailure)=>void)|null}} NativePlayReaction */
/** @typedef {{promise:Promise<void>,resolve:()=>void,reject:(reason:unknown)=>void,reaction:NativePlayReaction,progress?:{position:number,end:number}}} Attempt */
/** @typedef {{time:number,resume:boolean,actions:{preview:(seconds:number)=>void,finish:(commit:boolean)=>Promise<void>}|null}} Scrub */
/** @typedef {{remove:(()=>void)|null}} SubscriptionKey */
/** @typedef {Readonly<{active:boolean,preview(seconds:number):void,commit():Promise<void>,cancel():Promise<void>}>} ScrubSession */

const mediaEvents = ['loadedmetadata','durationchange','canplay','playing','waiting','pause','ended','error','timeupdate','progress','seeking','seeked','volumechange','ratechange','emptied'];
/** @param {unknown} result @param {(reason: unknown) => void} onRejected */
function observeResult(result, onRejected) {
  if (result === null || (typeof result !== 'object' && typeof result !== 'function')) return;
  // A native promise can shadow then or come from another window. Consume
  // its rejection directly without resolving its fulfilled value again.
  try {
    Promise.prototype.then.call(result, () => {}, onRejected);
  } catch {
    void Promise.resolve(result).then(() => {}, onRejected);
  }
}

/** @param {AudioPlayerOptions['onListenerError']} handler @param {unknown} reason */
function reportListenerError(handler, reason) {
  try {
    observeResult(handler?.(reason), () => {});
  } catch { /* Error reporting must not interrupt delivery. */ }
}

/** Observe async results without retaining the subscription or player.
 * @param {unknown} result @param {AudioPlayerOptions['onListenerError']} handler */
function observeListener(result, handler) {
  observeResult(result, error => reportListenerError(handler, error));
}

/** @type {readonly TimeRange[]} */
const emptyRanges = Object.freeze([]);
// Some native mixers quantize volume. Accept at most 0.005 percentage
// points of absolute deviation, never an approximate silent/full endpoint.
const volumeTolerance=0.00005;
/** @param {string} name @param {string} message */
const failure = (name, message) => new DOMException(message, name);
const aborted = () => failure('AbortError', 'Playback request was superseded');
// Internal publication capability; not exported from the package entry point.
export const publishWaveform = Symbol('publish waveform');
/** @type {WeakMap<readonly number[],string>} */
const generatedWaveforms = new WeakMap();
/** @param {unknown} value @param {number} min @param {number} max @param {string} name @returns {asserts value is number} */
function numberIn(value, min, max, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new TypeError('Invalid ' + name);
}
/** @param {unknown} value @param {string} name @returns {asserts value is boolean} */
function boolean(value, name) { if (typeof value !== 'boolean') throw new TypeError('Invalid ' + name); }
/** @param {unknown} value @returns {asserts value is RepeatMode} */
function repeatMode(value) { if (value !== 'off' && value !== 'one' && value !== 'all') throw new TypeError('Invalid repeat mode'); }
/** @typedef {{src:string,url:string,artwork:string|undefined,artworkUrl:string|null}} TrackSource */
/** @param {Playlist} playlist @param {string} base @param {Map<string,TrackSource>} [previous] */
function sources(playlist, base, previous) {
  if (!(playlist instanceof Playlist)) throw new TypeError('Expected a Playlist');
  // The lookup does not depend on playlist order. An immutable playlist
  // edit can therefore reuse the entire private lookup when membership
  // and all source fields are unchanged and the base was already checked.
  if(previous && previous.size===playlist.length && playlist.tracks.every(track=>{
    const cached=previous.get(track.id);
    return cached!==undefined && cached.src===track.src && cached.artwork===track.artwork;
  }))return previous;
  /** @type {Map<string,TrackSource>} */
  const urls = new Map();
  for (const track of playlist) {
    const cached = previous?.get(track.id);
    // Reuse only source fields already validated against this exact base.
    if (cached && cached.src===track.src && cached.artwork===track.artwork) {
      urls.set(track.id,cached);continue;
    }
    const url=cached && cached.src===track.src?cached.url:resolveMediaUrl(track.src,base);
    const artworkUrl=track.artwork===undefined?null:cached && cached.artwork===track.artwork?cached.artworkUrl:resolveMediaUrl(track.artwork,base);
    urls.set(track.id,{src:track.src,url,artwork:track.artwork,artworkUrl});
  }
  return urls;
}
/**
 * Automatically generated peaks belong to the requested resolved URL. An
 * explicit new waveform remains authoritative, while a reused generated
 * array must not follow its track to a different resource.
 * @param {Playlist} playlist @param {Map<string,TrackSource>} urls
 */
function stripStaleWaveforms(playlist,urls) {
  /** @type {Track[]|null} */ let copy=null;
  const tracks=playlist.tracks;
  for(let i=0;i<tracks.length;i++) {
    const track=tracks[i];
    if(!track?.waveform)continue;
    const origin=generatedWaveforms.get(track.waveform);
    if(origin!==undefined&&origin!==urls.get(track.id)?.url) {
      copy??=[...tracks];copy[i]=createTrack({...track,waveform:undefined});
    }
  }
  return copy===null?playlist:new Playlist(copy);
}
/** @param {TimeRanges} native @param {readonly TimeRange[]} previous */
function readRanges(native, previous) {
  /** @type {TimeRange[]|null} */
  let next = null;
  let count=0;
  for (let i = 0; i < native.length; i++) {
    const start = native.start(i), end = native.end(i);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start>end)continue;
    const old=previous[count];
    const unchanged=old!==undefined && old.start===start && old.end===end;
    if (!unchanged && next===null)next=previous.slice(0,count);
    if (next!==null)next.push(unchanged?old:Object.freeze({start,end}));
    count++;
  }
  if(count===0)return emptyRanges;
  if(next!==null)return Object.freeze(next);
  return count===previous.length?previous:Object.freeze(previous.slice(0,count));
}
/**
 * Querying seekable at HAVE_NOTHING can make WebKit/GStreamer cache a
 * zero duration for the whole resource. Wait for metadata on every load.
 * @param {HTMLAudioElement} media
 * @returns {TimeRanges|null}
 */
function seekableRanges(media) {
  return media.readyState === 0 ? null : media.seekable;
}
/**
 * A native backend can report zero duration while exposing a positive
 * position or seekable range (observed with WebKit/GStreamer). This is
 * contradictory metadata, not proof that the recording has ended.
 * Keep actual zero-length recordings distinct from unknown duration.
 * @param {HTMLAudioElement} media
 * @returns {number}
 */
function effectiveDuration(media) {
  const duration=media.duration;
  if(duration!==0)return duration;
  const ranges=seekableRanges(media);
  if(!ranges)return NaN;
  const position=media.currentTime;
  // Preserve the native command's short circuit when position alone is
  // already evidence that a zero duration is contradictory.
  return durationFromSample(duration,position,position>0||ranges.length===0?0:ranges.end(ranges.length-1));
}
/** @param {number} duration @param {number} position @param {number|null} seekableEnd */
function durationFromSample(duration,position,seekableEnd) {
  return duration===0 && (seekableEnd===null || position>0 || seekableEnd>0)?NaN:duration;
}
/**
 * Some native pipelines resume after a seek but defer the playing event
 * and play promise until EOF. Require two time updates with both a moving
 * playhead and a growing native played range in the same interval.
 * @param {HTMLAudioElement} media
 * @param {Attempt} attempt
 */
function confirmedPlayback(media,attempt) {
  const previous=attempt.progress;
  delete attempt.progress;
  if(media.paused || media.ended || media.seeking || media.readyState!==2)return false;
  const position=media.currentTime;
  const ranges=media.played;
  if(!ranges || !Number.isFinite(position))return false;
  for(let i=0;i<ranges.length;i++){
    const start=ranges.start(i), end=ranges.end(i);
    if(position<=start || position>end)continue;
    attempt.progress={position,end};
    return previous!==undefined && previous.position>=start &&
      position>previous.position && end>previous.end;
  }
  return false;
}
/** @param {number} code @returns {PlaybackFailure} */
function nativeFailure(code) {
  switch (code) {
    case 1: return Object.freeze({code:'aborted',message:'Audio loading was aborted',recoverable:true});
    case 2: return Object.freeze({code:'network',message:'Audio network error',recoverable:true});
    case 3: return Object.freeze({code:'decode',message:'Audio decoding failed',recoverable:false});
    case 4: return Object.freeze({code:'unsupported',message:'Audio source is unsupported',recoverable:false});
    default: return Object.freeze({code:'unknown',message:'Audio playback failed',recoverable:true});
  }
}
// Playback failures are already represented in the immutable state. Their
// public exception identity lets the view distinguish them from local action
// failures without comparing exception names or retaining requests.
/** @type {WeakSet<DOMException>} */
const reportedPlaybackFailures=new WeakSet();
/** @param {unknown} error */
export function isReportedPlaybackFailure(error) {
  return typeof error==='object'&&error!==null&&reportedPlaybackFailures.has(/** @type {DOMException} */ (error));
}
/** @param {PlaybackFailure} error */
function asException(error) {
  const names = {aborted:'AbortError',network:'NetworkError',decode:'EncodingError',unsupported:'NotSupportedError','not-allowed':'NotAllowedError',unknown:'OperationError'};
  const exception=failure(names[error.code],error.message);
  reportedPlaybackFailures.add(exception);
  return exception;
}
/** @param {unknown} error @returns {PlaybackFailure} */
function playFailure(error) {
  let name;
  try {
    // A media element from another window uses its own exception constructors.
    if (error instanceof Error || error instanceof DOMException) name = error.name;
    else if (error && typeof error === 'object' && 'name' in error) {
      const tag = Object.prototype.toString.call(error);
      if (tag === '[object Error]' || tag === '[object DOMException]') name = error.name;
    }
  } catch {
    // A broken rejection reason must not leave the play request pending.
    return nativeFailure(0);
  }
  if (name === 'NotAllowedError') return Object.freeze({code:'not-allowed',message:'Playback requires permission or a user gesture',recoverable:true});
  if (name === 'NotSupportedError') return nativeFailure(4);
  if (name === 'AbortError') return nativeFailure(1);
  return nativeFailure(0);
}

/**
 * Native play promises may remain pending after a controller has been
 * destroyed. Retain a separate callback-only cell, not the public request:
 * a rejected public Promise can retain its originating controller through
 * native error stack metadata even after its settle callback is cleared.
 * @param {Promise<void>} native @param {NativePlayReaction} reaction
 */
function observeNativePlay(native,reaction) {
  void Promise.resolve(native).then(()=>reaction.settle?.(),error=>reaction.settle?.(playFailure(error)));
}

/** @param {SubscriptionKey} key @returns {()=>void} */
function unsubscribeHandle(key) {
  return ()=>{const remove=key.remove;key.remove=null;remove?.();};
}
/** @param {Scrub} session @returns {ScrubSession} */
function scrubHandle(session) {
  return Object.freeze({
    get active(){return session.actions!==null;},
    /** @param {number} seconds */
    preview(seconds){session.actions?.preview(seconds);},
    commit(){return session.actions?.finish(true)??Promise.resolve();},
    cancel(){return session.actions?.finish(false)??Promise.resolve();}
  });
}

/** Internal controller construction; consumers use createAudioPlayer. */
export class AudioPlayer {
  /** @type {HTMLAudioElement|null} */ #media;
  /** @type {()=>string} */ #base;
  /** @type {Playlist} */ #playlist;
  /** @type {Map<string,TrackSource>} */ #urls;
  /** @type {string} */ #resolvedBase;
  /** @type {PlaybackOrder} */ #order;
  /** @type {string|null} */ #selected = null;
  /** @type {RepeatMode} */ #repeat;
  /** @type {PlaybackStatus} */ #status = 'empty';
  /** @type {PlaybackFailure|null} */ #error = null;
  /** @type {Attempt|null} */ #pending = null;
  /** @type {Scrub|null} */ #scrub = null;
  #intent = false;
  #buffering = false;
  /** @type {PlayerState|null} */ #snapshot = null;
  /** @type {Map<SubscriptionKey,{listener:Listener,after:number}>} */ #listeners = new Map();
  /** @type {({state:PlayerState,revision:number}|undefined)[]} */ #notifications = [];
  #revision = 0;
  #notifying = false;
  /** @type {AudioPlayerOptions['onListenerError']} */ #onListenerError;
  #handleEvent = (/** @type {Event} */ event) => this.#onMedia(event.type);

  /** @param {HTMLAudioElement} media @param {()=>string} base @param {AudioPlayerOptions} [options] */
  constructor(media, base, options = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('Expected audio player options');
    const {playlist = new Playlist(), preload = 'metadata', volume = 1, muted = false, playbackRate = 1, repeat = 'off', shuffle = false, onListenerError} = options;
    if (!['none','metadata','auto'].includes(preload)) throw new TypeError('Invalid preload');
    numberIn(volume, 0, 1, 'volume'); boolean(muted, 'muted'); numberIn(playbackRate, .5, 2, 'playback rate'); repeatMode(repeat); boolean(shuffle, 'shuffle');
    if (onListenerError !== undefined && typeof onListenerError !== 'function') throw new TypeError('Invalid listener error handler');
    this.#resolvedBase = base();
    this.#urls = sources(playlist,this.#resolvedBase);
    const prepared=stripStaleWaveforms(playlist,this.#urls);
    this.#media = media; this.#base = base; this.#playlist = prepared; this.#repeat = repeat; this.#onListenerError = onListenerError;
    this.#order = new PlaybackOrder(playlist.tracks.map(t => t.id));
    this.#selected = playlist.at(0)?.id ?? null;
    this.#order.setShuffle(shuffle, this.#selected);
    media.preload = preload; media.loop = false;
    this.#setVolume(volume); media.muted = muted; this.#setRate(playbackRate);
    try {
      this.#load(this.#selected);
      for (const event of mediaEvents) media.addEventListener(event, this.#handleEvent);
      this.#emit();
    } catch (error) {
      try { this.#release(); }
      catch (cleanup) { throw new AggregateError([error,cleanup],'Audio initialization and cleanup failed'); }
      throw error;
    }
  }

  /** @returns {HTMLAudioElement} */
  #audio() { if (this.#media === null) throw failure('InvalidStateError','Player is destroyed'); return this.#media; }
  /** @returns {PlayerState} */
  get state() { if (!this.#snapshot) throw new Error('Uninitialized player'); return this.#snapshot; }

  /** @param {Listener} listener @returns {()=>void} */
  subscribe(listener) {
    this.#audio();
    if (typeof listener !== 'function') throw new TypeError('Expected a listener');
    /** @type {SubscriptionKey} */ const key={remove:null};
    key.remove=()=>{this.#listeners.delete(key);};
    this.#listeners.set(key,{listener,after:this.#revision});
    return unsubscribeHandle(key);
  }

  /** @param {HTMLAudioElement} media */
  #reconcilePause(media) {
    // An unsolicited pause can precede its notification. Do not interpret
    // pending play or natural completion as an external interruption.
    if(media.paused && !media.ended && !this.#pending && this.#status==='playing'){
      this.#intent=false; this.#buffering=false; this.#status='paused';
      return true;
    }
    return false;
  }

  #emit() {
    const previous = this.#snapshot;
    const media = this.#media;
    // Immutable playlist and occurrence identity determine the same track
    // and canonical position. High-frequency media updates need no repeated
    // ID validation or playlist index lookup when those inputs are unchanged.
    const sameSelection=previous!==null&&previous.playlist===this.#playlist&&(previous.currentTrack?.id??null)===this.#selected;
    const track=sameSelection?previous.currentTrack:this.#selected===null?null:this.#playlist.get(this.#selected);
    const currentIndex=sameSelection?previous.currentIndex:track?this.#playlist.indexOf(track.id):-1;
    const source=track?this.#urls.get(track.id):undefined;
    const active = media !== null && track !== null;
    // Public commands can run between a native failure and its queued
    // error event. Reconcile the actual resource before every publication,
    // not only when a media event happens to expose it.
    if(active && media.error) {
      const pending=this.#pending; this.#pending=null; this.#clearScrub(); this.#intent=false; this.#buffering=false;
      const reason=nativeFailure(media.error.code);
      if(this.#error?.code!==reason.code || this.#status!=='error')this.#error=reason;
      this.#status='error';
      if(pending){pending.reaction.settle=null;pending.reject(asException(reason));}
    }
    if(active){
      this.#reconcilePause(media);
      // Readiness and recovery can precede their queued notifications.
      // Keep buffering until the resource actually becomes ready, pauses,
      // ends, or loses playback intent. Metadata alone does not mean play.
      if(this.#status==='loading' && media.readyState>=1)this.#status='ready';
      // Seeking away from a completed recording can clear native ended
      // before seeked/timeupdate arrives. Do not retain obsolete completion.
      if(this.#status==='ended' && !this.#intent && !media.ended)this.#status='paused';
      if(this.#buffering && (!this.#intent||media.paused||media.ended||media.readyState>=3))this.#buffering=false;
    }
    const nativeSeekable=active?seekableRanges(media):null;
    // A native range can change before its progress/metadata notification
    // arrives. Every published snapshot must agree with the current range.
    if(this.#scrub){
      if(!nativeSeekable||nativeSeekable.length===0)this.#clearScrub();
      else this.#scrub.time=this.#seekTarget(this.#scrub.time,nativeSeekable);
    }
    const position=active?media.currentTime:0;
    const seekable=nativeSeekable?readRanges(nativeSeekable,previous?.seekable??emptyRanges):emptyRanges;
    // Interpret contradictory zero duration using the position and copied
    // seekable ranges that this exact snapshot will publish, not new reads.
    const duration = active ? durationFromSample(media.duration,position,nativeSeekable?seekable.at(-1)?.end??0:null) : NaN;
    /** @type {PlayerState} */
    const next = {
      playlist:this.#playlist,currentTrack:track,currentSource:source?.url??null,currentArtwork:source?.artworkUrl??null,currentIndex,status:this.#status,
      currentTime:Number.isFinite(position)?Math.max(0,position):0,
      duration:Number.isFinite(duration) ? duration : null,isLive:duration === Infinity,
      buffered:active ? readRanges(media.buffered,previous?.buffered ?? emptyRanges) : emptyRanges,
      seekable,
      buffering:this.#buffering,seeking:active && this.#status!=='error' && !media.error && media.seeking,scrubTime:this.#scrub?.time ?? null,playPending:this.#pending !== null,
      volume:media?.volume ?? previous?.volume ?? 1,muted:media?.muted ?? previous?.muted ?? false,playbackRate:media?.playbackRate ?? previous?.playbackRate ?? 1,
      repeat:this.#repeat,shuffle:this.#order.shuffle,canNext:this.#order.adjacent(this.#selected,1,this.#repeat) !== null,canPrevious:this.#order.adjacent(this.#selected,-1,this.#repeat) !== null,error:this.#error
    };
    if (previous && Object.keys(next).every(key => { const k = /** @type {keyof PlayerState} */ (key); return next[k] === previous[k]; })) return;
    // Discarded candidates never escape. Freeze only published snapshots.
    this.#snapshot = Object.freeze(next);
    this.#notifications.push({state:next,revision:++this.#revision});
    if (this.#notifying) return;
    this.#notifying = true;
    try {
      for(let index=0;index<this.#notifications.length;index++) {
        const notification=this.#notifications[index];
        this.#notifications[index]=undefined;
        if (!notification) continue;
        const {state,revision}=notification;
        for (const [key, {listener,after}] of [...this.#listeners]) {
          // Subscribers start after the snapshot that existed at registration,
          // including snapshots queued by a reentrant command.
          if (revision<=after || !this.#listeners.has(key)) continue;
          try { observeListener(listener(state), this.#onListenerError); }
          catch (error) { reportListenerError(this.#onListenerError, error); }
        }
        if (state.status === 'destroyed') {
          for(const key of this.#listeners.keys())key.remove=null;
          this.#listeners.clear();this.#onListenerError=undefined;
        }
      }
    } finally { this.#notifications.length=0;this.#notifying=false; }
  }

  #clearScrub() {
    if(this.#scrub)this.#scrub.actions=null;
    this.#scrub=null;
  }

  #cancel() {
    const pending = this.#pending;
    this.#pending = null; this.#clearScrub(); this.#intent = false; this.#buffering = false;
    if(pending){pending.reaction.settle=null;pending.reject(aborted());}
  }

  /** @param {string|null} id */
  #load(id) {
    const media = this.#audio();
    this.#cancel(); media.pause();
    this.#selected = id; this.#error = null;
    this.#status = id === null ? 'empty' : 'loading';
    const url = id === null ? undefined : this.#urls.get(id)?.url;
    // Different occurrence IDs can resolve to the same URL. Reload the
    // resource to reset its position, without triggering a redundant src
    // assignment (which itself schedules native resource selection).
    if (url === undefined) media.removeAttribute('src'); else if(media.src!==url) media.src = url;
    media.load();
  }

  /** @param {Playlist} playlist */
  setPlaylist(playlist) {
    this.#audio();
    const base=this.#base(), sameBase=base===this.#resolvedBase;
    if(playlist===this.#playlist && sameBase){this.#emit();return;}
    const urls=sources(playlist,base,sameBase?this.#urls:undefined);
    playlist=stripStaleWaveforms(playlist,urls);
    const id = this.#selected;
    const retained = id !== null && urls.has(id) && urls.get(id)?.url === this.#urls.get(id)?.url;
    const selected = retained ? id : playlist.at(0)?.id ?? null;
    this.#order.replace(playlist.tracks.map(t=>t.id),selected,retained);
    this.#playlist = playlist; this.#urls = urls;this.#resolvedBase=base;
    if (!retained && (id !== null || selected !== null)) this.#load(selected);
    this.#emit();
  }
  /**
   * Publish derived metadata without changing the validated source set or
   * re-reading the document base. The owner may have changed it independently.
   * @param {string} id @param {string} source @param {readonly number[]} peaks
   */
  [publishWaveform](id,source,peaks) {
    const track=this.#selected===id?this.#playlist.get(id):null;
    if(!this.#media||!track||track.waveform!==undefined||this.#urls.get(id)?.url!==source)return;
    // Give this generated result its own canonical array, even if a provider
    // returned peaks already owned by another track.
    const playlist=this.#playlist.withUpdatedTrack({...track,waveform:[...peaks]});
    const waveform=playlist.get(id)?.waveform;
    if(!waveform)return;
    generatedWaveforms.set(waveform,source);
    this.#playlist=playlist;this.#emit();
  }
  /** @param {string} id */
  #select(id) {
    this.#audio();
    if (!this.#playlist.get(id)) throw new RangeError('Track ID is not in the playlist');
    if (id !== this.#selected) this.#load(id);
  }
  /** @param {string} id */
  select(id) { this.#select(id); this.#emit(); }

  /** @param {string} [id] @returns {Promise<void>} */
  play(id) {
    try {
      this.#audio(); if (id !== undefined) this.#select(id);
      if (this.#selected === null) throw failure('InvalidStateError','Playlist is empty');
      return this.#start();
    } catch (error) { return Promise.reject(error); }
  }

  /** @returns {Promise<void>} */
  #start() {
    const media = this.#audio();
    // Coalesce only while the resource is still viable. An explicit play
    // after a native failure retries it even if the old error notification
    // and its pending native play settlement have not yet been delivered.
    if (this.#pending && !media.error) return this.#pending.promise;
    this.#clearScrub();
    if (this.#status === 'error' || media.error) this.#load(this.#selected);
    this.#error = null; this.#intent = true;
    /** @type {()=>void} */ let resolve = () => {};
    /** @type {(reason:unknown)=>void} */ let reject = () => {};
    /** @type {Promise<void>} */ const promise = new Promise((ok,fail) => {resolve=ok;reject=fail;});
    /** @type {Attempt} */ const attempt = {promise,resolve,reject,reaction:{settle:null}};
    attempt.reaction.settle=error=>this.#settle(attempt,error);
    this.#pending = attempt;
    try { observeNativePlay(media.play(),attempt.reaction); }
    catch (error) { this.#settle(attempt,playFailure(error)); }
    this.#emit(); return promise;
  }

  /** @param {Attempt} attempt @param {PlaybackFailure} [error] */
  #settle(attempt,error) {
    if (this.#pending !== attempt || !this.#media) return;
    this.#pending = null;attempt.reaction.settle=null;
    const nativeError = this.#media.error;
    // Fulfillment is authoritative evidence that the current play request
    // started. Very short media can already be at a native completion when
    // the reaction runs. This is not an unsolicited pause or failed play.
    if(!nativeError && !error && this.#media.paused && this.#media.ended){
      attempt.resolve();this.#completeEnd(this.#media);return;
    }
    if (nativeError || error || this.#media.paused) {
      const reason = nativeError ? nativeFailure(nativeError.code) : error ?? nativeFailure(1);
      this.#intent = false; this.#buffering = false; this.#error = reason;
      this.#status = nativeError || reason.code === 'unsupported' ? 'error' : this.#media.readyState >= 1 ? 'paused' : 'loading';
      attempt.reject(asException(reason));
    } else { this.#status = 'playing'; attempt.resolve(); }
    this.#emit();
  }

  pause() {
    const media = this.#audio(); if (this.#selected === null) return;
    this.#cancel(); media.pause();
    if (this.#status !== 'error' && this.#status !== 'ended') this.#status = 'paused';
    this.#emit();
  }
  stop() {
    const media = this.#audio(); if (this.#selected === null) return;
    this.#cancel(); media.pause();
    try {
      const ranges=seekableRanges(media);
      if (this.#status !== 'error' && !media.error && ranges && ranges.length > 0) {
        // Cancellation and pause have already happened even if the native
        // position setter fails. Do not retain loading/playing on failure.
        if(this.#status!=='ended')this.#status='paused';
        media.currentTime = ranges.start(0);
        this.#status = 'paused';
      } else this.#load(this.#selected);
    } finally { this.#emit(); }
  }
  /** @param {number} seconds @param {TimeRanges} [available] @returns {number} */
  #seekTarget(seconds,available) {
    const media = this.#audio(); numberIn(seconds,0,Number.MAX_VALUE,'seek time');
    const ranges=available??seekableRanges(media);
    if (this.#selected === null || media.error || this.#status==='error' || !ranges || ranges.length === 0) {
      // A transport command can discover a lost range or native failure
      // before progress/error fires. Reconcile any existing preview now.
      if (!available) this.#emit();
      throw failure('InvalidStateError','Audio is not seekable');
    }
    // Native TimeRanges are sorted and normalized. Clamp outside the entire
    // range before comparing distances so very large finite targets cannot
    // lose the distinction between different endpoints through subtraction.
    const first=ranges.start(0);
    if(seconds<=first)return first;
    let end=ranges.end(0);
    if(seconds<=end)return seconds;
    for(let i=1;i<ranges.length;i++) {
      const start=ranges.start(i);
      if(seconds<start)return seconds-end<=start-seconds?end:start;
      end=ranges.end(i);
      if(seconds<=end)return seconds;
    }
    return end;
  }
  /** @param {number} seconds */
  seek(seconds) {
    const media=this.#audio(), target=this.#seekTarget(seconds);
    this.#clearScrub();
    // A queued timeupdate can precede seeking even after the seek has
    // finished. Progress from before the jump cannot confirm playback.
    if(this.#pending)delete this.#pending.progress;
    // The native setter can reject. Publish the actual position and the
    // invalidated session regardless, without masking the native error.
    try { media.currentTime=target; }
    finally { this.#emit(); }
  }
  /**
   * Start an exclusive preview transaction; actual media time is untouched
   * until commit. A newer transaction or transport command supersedes it.
   * @returns {ScrubSession}
   */
  beginScrub() {
    const media=this.#audio();
    const time=this.#seekTarget(media.currentTime);
    this.#reconcilePause(media);
    const resume=this.#scrub?.resume ?? this.#intent;
    this.#cancel(); media.pause();
    if (this.#status!=='ended') this.#status='paused';
    /** @type {Scrub} */ const session={time,resume,actions:null};this.#scrub=session;
    const player=this;
    session.actions={
      preview(seconds){
        // A disappearing range or native failure invalidates the session
        // even when its corresponding native event is still queued.
        const available=seekableRanges(media);
        if(media.error||!available||available.length===0){player.#emit();return;}
        session.time=player.#seekTarget(seconds,available);player.#emit();
      },
      finish(commit){return player.#finishScrub(session,commit);}
    };
    const handle=scrubHandle(session);
    this.#emit(); return handle;
  }
  /** @param {Scrub} session @param {boolean} commit @returns {Promise<void>} */
  async #finishScrub(session,commit) {
    if (this.#scrub!==session) return;
    this.#clearScrub();
    const media=this.#audio();
    try {
      const available=seekableRanges(media);
      if(media.error||!available||available.length===0)return;
      const target=commit?this.#seekTarget(session.time,available):media.currentTime;
      const duration=effectiveDuration(media);
      if (commit) {
        media.currentTime=target;
      }
      // Explicitly seeking to the end must not restart the recording.
      if(session.resume && !media.error && !media.ended && (!Number.isFinite(duration)||target<duration)) {
        await this.#start(); return;
      }
    } finally { this.#emit(); }
  }
  /** @param {1|-1} direction @returns {Promise<boolean>} */
  async #navigate(direction) {
    const media=this.#audio(); const id = this.#order.adjacent(this.#selected,direction,this.#repeat);
    const interrupted=this.#reconcilePause(media);
    if (id === null) { if(media.error||interrupted)this.#emit();return false; }
    // Navigation preserves intent only for a resource that has not failed.
    // load() clears the native error, so inspect it before replacing src.
    const resume = !media.error && (this.#scrub?.resume ?? this.#intent); this.#load(id);
    if (resume) await this.#start(); else this.#emit();
    return true;
  }
  next() { return this.#navigate(1); }
  previous() { return this.#navigate(-1); }
  /** @param {RepeatMode} mode */
  setRepeat(mode) { this.#audio(); repeatMode(mode); this.#repeat=mode; this.#emit(); }
  /** @param {boolean} enabled */
  setShuffle(enabled) { this.#audio(); boolean(enabled,'shuffle'); this.#order.setShuffle(enabled,this.#selected); this.#emit(); }
  /** @param {number} value */
  #setVolume(value) {
    const media=this.#audio(); numberIn(value,0,1,'volume');
    try { media.volume=value; } catch { throw failure('NotSupportedError','Volume cannot be changed'); }
    const actual=media.volume;
    if (!Number.isFinite(actual)||actual<0||actual>1||
        ((value===0||value===1)?actual!==value:Math.abs(actual-value)>volumeTolerance)) {
      throw failure('NotSupportedError','Volume cannot be changed');
    }
  }
  /** @param {number} value */
  setVolume(value) { this.#audio(); try { this.#setVolume(value); } finally { this.#emit(); } }
  /** @param {boolean} value */
  setMuted(value) {
    const media=this.#audio(); boolean(value,'muted');
    try { media.muted=value; } finally { this.#emit(); }
  }
  /** @param {number} value */
  #setRate(value) {
    const media=this.#audio(); numberIn(value,.5,2,'playback rate');
    const before=media.playbackRate, defaultBefore=media.defaultPlaybackRate;
    try { media.defaultPlaybackRate=value; media.playbackRate=value; if(media.playbackRate !== value || media.defaultPlaybackRate !== value) throw new Error(); }
    catch {
      // The native setters can fail independently, including during rollback.
      try { media.defaultPlaybackRate=defaultBefore; } catch { /* native limitation */ }
      try { media.playbackRate=before; } catch { /* native limitation */ }
      throw failure('NotSupportedError','Playback rate cannot be changed');
    }
  }
  /** @param {number} value */
  setPlaybackRate(value) { this.#audio(); try { this.#setRate(value); } finally { this.#emit(); } }

  /** @param {HTMLAudioElement} media */
  #completeEnd(media) {
    // A confirmed empty recording cannot make progress in repeat mode.
    // Stop rather than repeatedly starting an empty source or playlist.
    // A contradictory native zero duration is unknown, not empty.
    const next=effectiveDuration(media)===0&&this.#repeat!=='off'?null:this.#order.afterEnd(this.#selected,this.#repeat);
    this.#cancel(); this.#status='ended';
    if (next !== null) {
      // Native play() rewinds an ended, fully seekable finite resource.
      // Preserve its metadata and buffer instead of reloading on repeat.
      const ranges=seekableRanges(media);
      const reuse=next===this.#selected && Number.isFinite(media.duration) && media.duration>0 &&
        ranges!==null && ranges.length===1 && ranges.start(0)===0 && ranges.end(0)>=media.duration;
      if (!reuse) this.#load(next);
      void this.#start().catch(()=>{}); return;
    }
    this.#emit();
  }

  /** @param {string} type */
  #onMedia(type) {
    const media=this.#media;
    if (!media) return;
    if (this.#selected === null) {
      if (type === 'volumechange' || type === 'ratechange') this.#emit();
      return;
    }
    // The current native error is authoritative, regardless of which
    // queued event exposed it first. In particular, never advance or
    // repeat a failed resource on an ended event preceding its error event.
    if (media.error) {
      this.#emit();return;
    }
    const pending=this.#pending;
    if(pending && this.#intent){
      if(type==='waiting' || type==='seeking' || type==='seeked' || type==='pause' || type==='emptied'){
        delete pending.progress;
      } else if(type==='timeupdate' && this.#buffering && confirmedPlayback(media,pending)){
        this.#buffering=false;
        this.#settle(pending);
        return;
      }
    }
    // With a pending play, publish the final position but let #settle
    // own completion. An early ended event must not mask a rejection.
    if (type === 'ended' && media.ended && media.paused && this.#intent && !pending) {
      this.#completeEnd(media);
      return;
    } else if (type==='playing' && this.#intent && !media.paused && !media.ended) {
      this.#status='playing';
    } else if (type==='waiting' && this.#intent) this.#buffering=true;
    this.#emit();
  }

  destroy() { this.#release(); }

  #release() {
    const media=this.#media; if (!media) return;
    // Revoke native callbacks before cleanup can dispatch further events.
    this.#media=null;
    this.#cancel();
    const errors=[];
    for (const event of mediaEvents) {
      try { media.removeEventListener(event,this.#handleEvent); } catch (error) { errors.push(error); }
    }
    try { media.pause(); } catch (error) { errors.push(error); }
    try { media.removeAttribute('src'); } catch (error) { errors.push(error); }
    try { media.load(); } catch (error) { errors.push(error); }
    this.#playlist=new Playlist(); this.#urls.clear(); this.#selected=null;
    this.#order.replace([],null,false); this.#status='destroyed'; this.#error=null;
    this.#base=()=>'';this.#resolvedBase='';this.#emit();
    if (errors.length===1) throw errors[0];
    if (errors.length>1) throw new AggregateError(errors,'Audio cleanup failed');
  }
}

/** @param {AudioPlayerOptions} [options] @returns {AudioPlayer} */
export function createAudioPlayer(options) {
  if (typeof document === 'undefined') throw failure('NotSupportedError','Audio playback requires a browser document');
  return new AudioPlayer(document.createElement('audio'),()=>document.baseURI,options);
}
