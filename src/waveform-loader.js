import { createWaveformPeaks, normalizeWaveform } from './waveform.js';
import { resolveMediaUrl } from './playlist.js';
import { publishWaveform } from './player.js';

/** @typedef {{bins?:number,maxBytes?:number,maxDuration?:number,maxSamples?:number,signal?:AbortSignal,timeoutMs?:number|null,mode?:'native'|'pcm-wav'}} WaveformLoadOptions */

// A module instance shares a bounded FIFO across all built-in analyses.
// Acquire before reading encoded bytes. A canceled native Blob read or
// decode continues to own its slot until actual native settlement.
const activeLimit=2,waitingLimit=64;
// Bound consecutive microtask-only reads, including empty chunks.
const streamReadBatch=512;
const analysisSampleBatch=262_144;
const maxWavChunks=4096;
let activeAnalyses=0;
/** @type {Set<()=>void>} */
const waitingAnalyses=new Set();

/**
 * Native signal dependencies propagate abort even when a host listener on
 * the supplied signal stops immediate event propagation. Do not expose the
 * dependent signal to the host's fetch implementation. Older engines fall
 * back to observing the supplied signal itself.
 * @param {AbortSignal|undefined} signal
 * @returns {AbortSignal|undefined}
 */
function cancellationEvents(signal) {
  return signal&&typeof AbortSignal.any==='function'?AbortSignal.any([signal]):signal;
}

// Older AbortController implementations lack reason and throwIfAborted().
/** @param {AbortSignal} signal */
function abortReason(signal) {
  const reason=signal.reason;
  return reason===undefined?new DOMException('Waveform analysis aborted','AbortError'):reason;
}

/** @param {AbortSignal|undefined} signal */
function checkAborted(signal) {
  if(signal?.aborted)throw abortReason(signal);
}

function releaseAnalysis() {
  activeAnalyses--;
  for(const grant of waitingAnalyses){
    if(activeAnalyses>=activeLimit)break;
    grant();
  }
}

/** @param {AbortSignal|undefined} signal @returns {Promise<void>|null} */
function acquireAnalysis(signal) {
  checkAborted(signal);
  if(activeAnalyses<activeLimit && waitingAnalyses.size===0){
    activeAnalyses++;
    return null;
  }
  if(waitingAnalyses.size>=waitingLimit)throw new DOMException('Too many queued waveform analyses','QuotaExceededError');
  const events=cancellationEvents(signal);
  return new Promise((resolve,reject)=>{
    let cleaned=false;
    const cleanup=()=>{
      if(cleaned)return;
      cleaned=true;
      waitingAnalyses.delete(grant);
      events?.removeEventListener('abort',abort);
    };
    const abort=()=>{
      if(!signal?.aborted)return;
      cleanup();reject(abortReason(signal));
    };
    const grant=()=>{
      // Reserve before releasing the waiting listener: a host signal
      // implementation may synchronously submit another analysis or abort.
      activeAnalyses++;
      try {
        cleanup();
        checkAborted(signal);
        resolve();
      } catch(error) {
        // The rejected waiter never takes ownership in readWaveform.
        // Leave the slot available for the release loop's next FIFO grant.
        activeAnalyses--;
        reject(error);
      }
    };
    waitingAnalyses.add(grant);
    events?.addEventListener('abort',abort);
  });
}

/**
 * The pending native promise must not capture the caller's signal, encoded
 * bytes, decoder or wrapper promise through the scheduler's release handler.
 * @param {Promise<unknown>} native
 */
function releaseAfterNative(native) {
  void native.then(releaseAnalysis,releaseAnalysis);
}
/** @param {unknown} value @param {string} name */
function positiveInteger(value, name) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw new TypeError('Invalid ' + name);
}

/**
 * Keep pending native decoder/read reactions independent of the wrapper,
 * caller signal and abort reason. They may outlive cancellation indefinitely.
 * @template T
 * @param {Promise<T>} promise
 * @param {{resolve:((value:T)=>void)|null,reject:((error:unknown)=>void)|null}} callbacks
 * @param {((value:T)=>void)|undefined} discard
 */
function observeAbortable(promise,callbacks,discard) {
  void promise.then(value=>{
    const resolve=callbacks.resolve;
    if(resolve)resolve(value);else discard?.(value);
  },error=>callbacks.reject?.(error));
}

/**
 * @template T
 * @param {Promise<T>} promise
 * @param {AbortSignal|undefined} signal
 * @param {(value:T)=>void} [discard]
 * @returns {Promise<T>}
 */
function abortable(promise, signal, discard) {
  if (!signal) return promise;
  /** @type {{resolve:((value:T)=>void)|null,reject:((error:unknown)=>void)|null}} */
  const callbacks={resolve:null,reject:null};
  const events=cancellationEvents(signal);
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      callbacks.resolve=null;callbacks.reject=null;
      events?.removeEventListener('abort', abort);
    };
    // dispatchEvent('abort') does not change the signal's aborted flag.
    // Keep the listener installed until a real abort or native settlement.
    const abort = () => {if(signal.aborted)callbacks.reject?.(abortReason(signal));};
    callbacks.resolve=value=>{cleanup();resolve(value);};
    callbacks.reject=error=>{cleanup();reject(error);};
    observeAbortable(promise,callbacks,discard);
    if (signal.aborted) abort(); else events?.addEventListener('abort', abort);
  });
}

/**
 * Yield to tasks even if a fragmented producer never waits for I/O.
 * Background timers can be throttled; cancel the timer itself when the
 * public abortable wrapper rejects instead of leaving callbacks queued.
 * @param {AbortSignal|undefined} signal
 */
async function yieldReadTask(signal) {
  let timer;
  try {
    await abortable(new Promise(resolve=>{timer=setTimeout(()=>resolve(undefined),0);}),signal);
  } finally {clearTimeout(timer);}
}

/** @param {Response} response */
function discardResponse(response) {
  if(response.body)void response.body.cancel().catch(()=>{});
}

/** @param {string} url @param {number} maxBytes @param {AbortSignal|undefined} signal */
async function readUrl(url, maxBytes, signal) {
  // Native fetch respects its signal. A host-provided fetch implementation
  // may settle late or ignore it; the caller must still settle promptly.
  // Discard any late response without retaining the signal in its reaction.
  const response = await abortable(fetch(url, { credentials:'same-origin', ...(signal ? {signal} : {}) }),signal,discardResponse);
  // Cancellation can also occur after the fetch reaction fulfilled the
  // wrapper but before this continuation consumes the response.
  if(signal?.aborted){discardResponse(response);checkAborted(signal);}
  const body = response.body;
  if (response.status !== 200 || !body) {
    if (body) void body.cancel().catch(() => {});
    throw new DOMException('A complete audio response is required','NetworkError');
  }
  if (Number(response.headers.get('content-length')) > maxBytes) {
    void body.cancel().catch(() => {});
    throw new RangeError('Audio file exceeds the encoded byte limit');
  }
  const reader = body.getReader();
  // Cancel the reader directly as well as passing the signal to fetch. A
  // pending read then settles even if the response producer is stalled.
  const events=cancellationEvents(signal);
  const abort = () => { if(signal?.aborted)void reader.cancel(abortReason(signal)).catch(() => {}); };
  events?.addEventListener('abort',abort);
  let buffer = new Uint8Array(0);
  let length = 0,reads=0;
  try {
    for (;;) {
      checkAborted(signal);
      const {done, value} = await reader.read();
      checkAborted(signal);
      if (done) break;
      if (value.byteLength > maxBytes - length) throw new RangeError('Audio file exceeds the encoded byte limit');
      // Copy a received chunk before yielding to the task queue. A custom
      // response producer can reuse its buffer as soon as its task runs.
      if (value.byteLength !== 0) {
        const required=length+value.byteLength;
        // Bound capacity by the encoded byte limit and avoid retaining one
        // allocation/reference per network chunk, however fragmented the stream.
        if (required>buffer.byteLength) {
          const next=new Uint8Array(Math.min(maxBytes,Math.max(required,buffer.byteLength*2,8192)));
          next.set(buffer.subarray(0,length));buffer=next;
        }
        buffer.set(value,length);length=required;
      }
      // A producer can satisfy reads immediately without yielding to tasks.
      // Let UI/timer abort delivery run even for zero-byte fragments. The
      // wrapper also observes cancellation if a background timer is delayed.
      if(++reads===streamReadBatch){
        reads=0;
        await yieldReadTask(signal);
        checkAborted(signal);
      }
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    // The public loader boundary reconciles the error with cancellation.
    throw error;
  } finally {
    events?.removeEventListener('abort',abort);
    reader.releaseLock();
  }
  return length===buffer.byteLength?buffer.buffer:buffer.slice(0,length).buffer;
}


/** @param {string} message */
function invalidWav(message){return new DOMException(message,'EncodingError');}

/**
 * Strict little-endian RIFF/WAVE subset. No compressed or extensible format
 * is sent to a native decoder, even when it uses a misleading file suffix.
 * @param {DataView} view
 */
function wavLayout(view) {
  const size=view.byteLength;
  if(size<12||view.getUint32(0)!==0x52494646||view.getUint32(8)!==0x57415645||
    view.getUint32(4,true)!==size-8)throw invalidWav('Invalid RIFF/WAVE container');
  /** @type {{format:number,channels:number,rate:number,width:number,align:number}|null} */ let layout=null;
  let dataOffset=-1,dataSize=0,chunks=0;
  for(let offset=12;offset<size;){
    if(++chunks>maxWavChunks||size-offset<8)throw invalidWav('Invalid or excessively fragmented WAVE chunks');
    const tag=view.getUint32(offset),length=view.getUint32(offset+4,true);
    const start=offset+8,next=start+length+(length%2);
    if(next>size)throw invalidWav('Truncated WAVE chunk');
    if(tag===0x666d7420){
      if(layout!==null||(length!==16&&length!==18)||(length===18&&view.getUint16(start+16,true)!==0))
        throw invalidWav('Unsupported or duplicate WAVE format chunk');
      const format=view.getUint16(start,true),channels=view.getUint16(start+2,true);
      const rate=view.getUint32(start+4,true),byteRate=view.getUint32(start+8,true);
      const align=view.getUint16(start+12,true),bits=view.getUint16(start+14,true);
      const width=bits/8;
      if(!((format===1&&[8,16,24,32].includes(bits))||(format===3&&bits===32)))
        throw invalidWav('Expected uncompressed integer PCM or 32-bit floating-point WAVE');
      if(!channels||!rate||align!==channels*width||byteRate!==rate*align)
        throw invalidWav('Invalid WAVE channel or sample layout');
      layout={format,channels,rate,width,align};
    }else if(tag===0x64617461){
      if(dataOffset!==-1)throw invalidWav('Duplicate WAVE data chunk');
      dataOffset=start;dataSize=length;
    }
    offset=next;
  }
  if(!layout||dataOffset===-1||!dataSize||dataSize%layout.align!==0)
    throw invalidWav('Missing or incomplete WAVE samples');
  return {...layout,dataOffset,frames:dataSize/layout.align};
}

/** @param {DataView} view @param {number} offset @param {number} format @param {number} width */
function wavSample(view,offset,format,width){
  if(format===3)return view.getFloat32(offset,true);
  if(width===1)return (view.getUint8(offset)-128)/128;
  if(width===2)return view.getInt16(offset,true)/32768;
  if(width===3){
    const value=view.getUint8(offset)|(view.getUint8(offset+1)<<8)|(view.getUint8(offset+2)<<16);
    return ((value<<8)>>8)/8388608;
  }
  return view.getInt32(offset,true)/2147483648;
}

/**
 * Direct peak scan: no native decoder, resampling, or full PCM allocation.
 * Every bound is validated before scanning the encoded PCM.
 * @param {ArrayBuffer} bytes @param {number} bins @param {number} maxDuration
 * @param {number} maxSamples @param {AbortSignal|undefined} signal
 * @returns {Promise<readonly number[]>}
 */
async function readPcmWaveform(bytes,bins,maxDuration,maxSamples,signal){
  const view=new DataView(bytes);
  const {format,channels,rate,width,align,dataOffset,frames}=wavLayout(view);
  if(frames/rate>maxDuration||frames*channels>maxSamples)throw new RangeError('PCM audio exceeds the analysis limit');
  const count=Math.min(bins,frames),peaks=[];
  let budget=analysisSampleBatch;
  for(let bin=0;bin<count;bin++){
    const start=dataOffset+Math.floor(bin*frames/count)*align,end=dataOffset+Math.floor((bin+1)*frames/count)*align;
    let peak=0;
    for(let offset=start;offset<end;offset+=width){
      const sample=wavSample(view,offset,format,width);
      if(!Number.isFinite(sample))throw invalidWav('Nonfinite WAVE sample');
      peak=Math.max(peak,Math.abs(sample));
      if(--budget===0){
        budget=analysisSampleBatch;
        await yieldReadTask(signal);
        checkAborted(signal);
      }
    }
    peaks.push(Math.min(1,peak));
  }
  return Object.freeze(peaks);
}

/**
 * Opt-in whole-file analysis using an offline decoder at 16 kHz (default)
 * or a bounded direct uncompressed PCM WAVE scan. URL requests
 * require CORS permission and use same-origin credentials. Encoded byte limits
 * apply before decoding; duration/sample limits apply AFTER native decoding.
 * Aborting rejects promptly but cannot interrupt a running native decode.
 * @param {Blob|string} source
 * @param {WaveformLoadOptions} [options]
 * @returns {Promise<readonly number[]>}
 */
export async function loadAudioWaveform(source, options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('Expected waveform options');
  const {timeoutMs=60_000,signal:caller}=options;
  // Read only the documented fields, including inherited and nonenumerable
  // properties. Copying an options object with rest/spread would silently
  // discard some caller-supplied resource limits and the strict PCM mode.
  const {bins=96,maxBytes=16*1024*1024,maxDuration=600,maxSamples=20_000_000,mode='native'}=options;
  checkAborted(caller);
  // Null explicitly opts out and retains the caller's original signal.
  let signal=caller;
  /** @type {unknown} */ let cancellationReason;
  /** @type {ReturnType<typeof setTimeout>|undefined} */ let timer;
  /** @type {AbortSignal|undefined} */ let events;
  /** @type {(()=>void)|undefined} */ let forward;
  if(timeoutMs!==null){
    positiveInteger(timeoutMs,'timeoutMs');
    if(timeoutMs>2_147_483_647)throw new TypeError('Invalid timeoutMs');
    const controller=new AbortController();
    signal=controller.signal;
    events=cancellationEvents(caller);
    // Legacy controllers discard abort(reason). Save the first reason
    // before notifying listeners, including reentrant aborts.
    const abort=(/** @type {unknown} */ reason)=>{
      if(controller.signal.aborted)return;
      cancellationReason=reason;
      controller.abort(reason);
    };
    forward=()=>{if(caller?.aborted)abort(abortReason(caller));};
    timer=setTimeout(()=>abort(caller?.aborted?abortReason(caller):new DOMException('Waveform analysis deadline exceeded','TimeoutError')),timeoutMs);
  }
  const checkCancellation=()=>{
    // Preserve the effective signal's first delivered reason. On older
    // engines a host can stop the caller's abort event before forwarding;
    // its actual aborted state still takes precedence over a result.
    if(cancellationReason!==undefined)throw cancellationReason;
    checkAborted(signal);
    if(signal!==caller)checkAborted(caller);
  };
  try{
    if(forward)events?.addEventListener('abort',forward);
    // Reconcile cancellation at the actual public promise boundary, not
    // just within the nested reader or cooperative peak scanner.
    const peaks=await readWaveform(source,{bins,maxBytes,maxDuration,maxSamples,mode,...(signal?{signal}:{})});
    checkCancellation();
    return peaks;
  }catch(error){
    checkCancellation();throw error;
  }finally{
    if(timer!==undefined)clearTimeout(timer);
    if(forward)events?.removeEventListener('abort',forward);
  }
}


/**
 * Large decoded buffers are scanned cooperatively without allocating another
 * full PCM buffer. Each original bin is split into contiguous subarray views;
 * taking the maximum of partial maxima is exactly the synchronous result.
 * @param {AudioBuffer} audio @param {number} bins @param {AbortSignal|undefined} signal
 * @returns {Promise<readonly number[]>}
 */
async function readDecodedPeaks(audio,bins,signal){
  const channels=Array.from({length:audio.numberOfChannels},(_,index)=>audio.getChannelData(index));
  if(audio.length*audio.numberOfChannels<=analysisSampleBatch)return createWaveformPeaks(channels,bins);
  const length=audio.length,count=Math.min(bins,length);
  const peaks=new Array(count).fill(0);
  let budget=analysisSampleBatch;
  for(const channel of channels){
    if(channel.length!==length)throw new TypeError('Invalid decoded PCM channel length');
    for(let bin=0;bin<count;bin++){
      let offset=Math.floor(bin*length/count);
      const end=Math.floor((bin+1)*length/count);
      while(offset<end){
        const stop=Math.min(end,offset+budget);
        const partial=createWaveformPeaks([channel.subarray(offset,stop)],1)[0]??0;
        peaks[bin]=Math.max(peaks[bin],partial);
        budget-=stop-offset;offset=stop;
        if(budget===0){
          budget=analysisSampleBatch;
          await yieldReadTask(signal);
          checkAborted(signal);
        }
      }
    }
  }
  return Object.freeze(peaks);
}

/** @typedef {Required<Omit<WaveformLoadOptions,'timeoutMs'|'signal'>> & Pick<WaveformLoadOptions,'signal'>} ReadWaveformOptions */
/** @param {Blob|string} source @param {ReadWaveformOptions} options */
async function readWaveform(source,options) {
  const {bins,maxBytes,maxDuration,maxSamples,signal,mode} = options;
  if(mode!=='native'&&mode!=='pcm-wav')throw new TypeError('Invalid waveform analysis mode');
  positiveInteger(bins,'bins'); if (bins>512) throw new TypeError('Expected 1–512 waveform bins');
  positiveInteger(maxBytes,'maxBytes'); positiveInteger(maxSamples,'maxSamples');
  if (typeof maxDuration!=='number' || !Number.isFinite(maxDuration) || maxDuration<=0) throw new TypeError('Invalid maxDuration');
  checkAborted(signal);
  if (typeof source !== 'string') {
    // Native Blob accessors accept real Blob/File objects from other realms
    // and cannot be bypassed by an own size property on the input object.
    const sizeGetter=typeof Blob==='function'?Object.getOwnPropertyDescriptor(Blob.prototype,'size')?.get:undefined;
    let size;
    try {
      if(!sizeGetter)throw new TypeError();
      size=sizeGetter.call(source);
    } catch { throw new TypeError('Expected an audio Blob or URL'); }
    if(size>maxBytes)throw new RangeError('Audio file exceeds the encoded byte limit');
  }
  if (mode==='native'&&typeof OfflineAudioContext==='undefined') throw new DOMException('Offline audio decoding is unavailable','NotSupportedError');
  const url = typeof source==='string' ? resolveMediaUrl(source,typeof document==='undefined'?undefined:document.baseURI) : null;
  let ownsSlot=false;
  try {
    const waiting=acquireAnalysis(signal);
    if(waiting)await waiting;
    ownsSlot=true;
    checkAborted(signal);
    let bytes;
    if(typeof source==='string')bytes=await readUrl(/** @type {string} */ (url),maxBytes,signal);
    else {
      // Blob.arrayBuffer cannot be interrupted. If the public wrapper
      // rejects while it is pending, keep admission with the native read.
      // Successful reads retain the same slot through decoder creation.
      const nativeRead=Blob.prototype.arrayBuffer.call(source);
      try{bytes=await abortable(nativeRead,signal);}
      catch(error){
        releaseAfterNative(nativeRead);ownsSlot=false;
        throw error;
      }
    }
    checkAborted(signal);
    if (bytes.byteLength>maxBytes) throw new RangeError('Audio file exceeds the encoded byte limit');
    if (bytes.byteLength===0) throw new TypeError('Audio file is empty');
    if(mode==='pcm-wav')return await readPcmWaveform(bytes,bins,maxDuration,maxSamples,signal);
    const decoder = new OfflineAudioContext(1,1,16000);
    const native=decoder.decodeAudioData(bytes);
    let audio;
    try{audio=await abortable(native,signal);}
    catch(error){
      releaseAfterNative(native);
      ownsSlot=false; // Native settlement now owns release.
      throw error;
    }
    checkAborted(signal);
    if (audio.duration>maxDuration || audio.length*audio.numberOfChannels>maxSamples) throw new RangeError('Decoded audio exceeds the analysis limit');
    return await readDecodedPeaks(audio,bins,signal);
  } finally {if(ownsSlot)releaseAnalysis();}
}

/** @typedef {import('./player.js').AudioPlayer} AudioPlayer */
/** @typedef {import('./playlist.js').Track} Track */
/** @typedef {{load:(this:void,track:Track,signal:AbortSignal,source:string)=>readonly number[]|null|Promise<readonly number[]|null>,onError?:(this:void,error:unknown,track:Track)=>void}} WaveformBindingOptions */
/** @typedef {{start:()=>readonly number[]|null|Promise<readonly number[]|null>,publish:(waveform:readonly number[]|null)=>void,report:(error:unknown)=>void}} JobCallbacks */
/** @typedef {{controller:AbortController|null,settled:boolean,callbacks:JobCallbacks|null}} ProviderReaction */
/** @typedef {{id:string,source:string,reaction:ProviderReaction}} Job */
/** @typedef {{dispose:(()=>void)|null}} BindingLifetime */
/** @type {WeakSet<AudioPlayer>} */
const boundPlayers=new WeakSet();

/** @param {BindingLifetime} lifetime @returns {()=>void} */
function bindingHandle(lifetime) {
  return ()=>{const dispose=lifetime.dispose;lifetime.dispose=null;dispose?.();};
}
/**
 * Promise reactions retain only the detachable reaction cell, not the
 * selected track, source identity or binding scope. Cancellation detaches
 * its callbacks even if the provider ignores abort and never settles.
 * @param {ProviderReaction} job
 */
function scheduleJob(job) {
  void Promise.resolve().then(()=>job.callbacks?job.callbacks.start():null).then(waveform=>{
    job.settled=true;job.callbacks?.publish(waveform);
  }).catch(error=>{
    job.settled=true;job.callbacks?.report(error);
  }).finally(()=>{job.callbacks=null;job.controller=null;});
}

/**
 * Opt in once per controller, not once per view. The host chooses how to load
 * waveform data. Only the currently selected track is analyzed. Errors never
 * change playback state; returning null opts out of the selected occurrence.
 * @param {AudioPlayer} player
 * @param {WaveformBindingOptions} options
 * @returns {()=>void} Idempotent teardown; also triggered by player.destroy().
 */
export function bindAudioWaveforms(player, options) {
  if(!options||typeof options!=='object'||Array.isArray(options))throw new TypeError('Expected a waveform provider');
  // Validate exactly the callbacks this binding will use. Getters may
  // return different values on subsequent reads or run host code.
  const {load,onError}=options;
  if(typeof load!=='function'||(onError!==undefined&&typeof onError!=='function'))throw new TypeError('Expected a waveform provider');
  if(boundPlayers.has(player))throw new DOMException('A waveform provider is already bound to this player','InvalidStateError');
  /** @type {Job|null} */ let job=null;
  let disposed=false;
  /** @type {BindingLifetime} */ const lifetime={dispose:null};
  const cancel=()=>{
    const old=job?.reaction;job=null;
    if(old){
      const controller=old.controller;old.controller=null;old.callbacks=null;
      if(!old.settled)controller?.abort();
    }
  };
  /** @param {Job} candidate */
  function isCurrent(candidate) {
    const {currentTrack:track,currentSource:source,status}=player.state;
    return !disposed && job===candidate && candidate.reaction.controller!==null && !candidate.reaction.controller.signal.aborted && status!=='destroyed' && track!==null && track.id===candidate.id && source===candidate.source && track.waveform===undefined;
  }
  /** @param {import('./player.js').PlayerState} [state] */
  function observe(state=player.state) {
    if (disposed) return;
    const {status,currentTrack:track,currentSource:source}=state;
    if (status==='destroyed') { dispose(); return; }
    // A prior subscriber can synchronously switch away and back before a
    // notification reaches this binding. The intervening snapshot still
    // retires the old occurrence, even if the latest source matches again.
    const eligible=track!==null && source!==null && track.waveform===undefined;
    if(job&&(!eligible||job.id!==track?.id||job.source!==source))cancel();
    // Historical notifications establish invalidation, not admission. Only
    // allocate when observing the current snapshot, not an already retired one.
    // In particular, abort callbacks can synchronously select another
    // resource, supply peaks or destroy the player.
    if(disposed||state!==player.state||!eligible||job)return;
    const controller=new AbortController();
    /** @type {Job} */ const current={id:track.id,source,reaction:{controller,settled:false,callbacks:null}};job=current;
    let input=track;
    current.reaction.callbacks={
      start(){
        // Metadata can change after scheduling without replacing the source.
        // Keep the actual provider input for any later error notification.
        if(!isCurrent(current))return null;
        const track=player.state.currentTrack;
        if(!track)return null;
        input=track;
        return load(track,controller.signal,source);
      },
      publish(waveform){
        if (!isCurrent(current) || waveform===null) return;
        // Validation can invoke provider-defined accessors. Copy the peaks
        // before reading authoritative player state, then recheck the job.
        const peaks=normalizeWaveform(waveform);
        if (!isCurrent(current)) return;
        player[publishWaveform](track.id,source,peaks);
      },
      report(error){
        if(!isCurrent(current)||!onError)return;
        // Reporting is independent of analysis and must not delay cleanup.
        try { void Promise.resolve(onError(error,input)).catch(()=>{}); }
        catch { /* isolate synchronous reporting errors too */ }
      }
    };
    scheduleJob(current.reaction);
  }
  /** @type {()=>void} */ let unsubscribe=()=>{};
  function dispose() {
    if(disposed)return;
    disposed=true;lifetime.dispose=null;
    // Release ownership before abort dispatch: a host can synchronously
    // bind its replacement from a provider's abort listener.
    boundPlayers.delete(player);unsubscribe();cancel();
  }
  lifetime.dispose=dispose;
  boundPlayers.add(player);
  try{
    unsubscribe=player.subscribe(observe);
    observe();
    return bindingHandle(lifetime);
  }catch(error){dispose();throw error;}
}
