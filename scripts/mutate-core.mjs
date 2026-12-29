// A dependency-free, curated mutation gate for the headless contract.
// This is not a general mutation engine or a whole-library mutation score.
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root=fileURLToPath(new URL('../',import.meta.url));
const mutants=[
  ['player.js','rebuild the source lookup for unchanged membership and metadata','}))return previous;','})){}'],
  ['player.js','reuse a same-size source lookup without verifying all source fields','return cached!==undefined && cached.src===track.src && cached.artwork===track.artwork;','return true;'],
  ['player.js','reuse sources across a changed base','sameBase?this.#urls:undefined','this.#urls'],
  ['player.js','reuse a replaced audio URL','cached && cached.src===track.src?cached.url','cached?cached.url'],
  ['player.js','skip updated artwork validation','cached.artworkUrl:resolveMediaUrl(track.artwork,base);','cached.artworkUrl:track.artwork;'],
  ['player.js','omit resolved artwork from the snapshot','currentArtwork:source?.artworkUrl??null','currentArtwork:null'],
  ['player.js','repeat immutable selection lookups for time-only snapshots','const sameSelection=previous!==null&&previous.playlist===this.#playlist&&(previous.currentTrack?.id??null)===this.#selected;','const sameSelection=false;'],
  ['player.js','reuse selection across a different playlist','previous!==null&&previous.playlist===this.#playlist&&(previous.currentTrack?.id??null)===this.#selected','previous!==null&&(previous.currentTrack?.id??null)===this.#selected'],
  ['player.js','freeze a discarded snapshot candidate','if (previous && Object.keys(next).every','Object.freeze(next);\n    if (previous && Object.keys(next).every'],
  ['player.js','publish a mutable snapshot','this.#snapshot = Object.freeze(next);','this.#snapshot = next;'],
  ['player.js','read native time twice while constructing a snapshot','currentTime:Number.isFinite(position)?Math.max(0,position):0,','currentTime:Number.isFinite(position)?Math.max(0,active?media.currentTime:0):0,'],
  ['player.js','ignore range end changes','old.start===start && old.end===end','old.start===start'],
  ['player.js','drop earlier subscriber registration boundary','revision<=subscription.after || !this.#listeners.has(key)','!this.#listeners.has(key)'],
  ['player.js','lose queued notifications','index<this.#notifications.length','index<1'],
  ['player.js','ignore an actual playing event',"this.#status='playing';\n    } else if (type==='waiting'","\n    } else if (type==='waiting'"],
  ['player.js','mark ready media as buffering','||media.readyState>=3))this.#buffering=false','))this.#buffering=false'],
  ['player.js','clear buffering on stale canplay',"else if (type==='waiting' && this.#intent) this.#buffering=true;","else if (type==='waiting' && this.#intent) this.#buffering=true;\n    else if(type==='canplay')this.#buffering=false;"],
  ['player.js','leave metadata-ready media loading until a native notification',"if(this.#status==='loading' && media.readyState>=1)this.#status='ready';",''],
  ['player.js','clear current buffering on stale playing notification',"this.#status='playing';\n    } else if (type==='waiting'","this.#status='playing';this.#buffering=false;\n    } else if (type==='waiting'"],
  ['player.js','clear current buffering on fulfilled play request',"} else { this.#status = 'playing'; attempt.resolve(); }","} else { this.#status = 'playing'; this.#buffering=false; attempt.resolve(); }"],
  ['player.js','keep playing intent after a native pause',"this.#intent=false; this.#buffering=false; this.#status='paused';","this.#buffering=false; this.#status='paused';"],
  ['player.js','skip native pause reconciliation during state publication','if(active){\n      this.#reconcilePause(media);','if(active){'],
  ['player.js','inherit interrupted intent when starting a scrub','this.#reconcilePause(media);\n    const resume=this.#scrub?.resume ?? this.#intent;','const resume=this.#scrub?.resume ?? this.#intent;'],
  ['player.js','inherit interrupted intent on navigation','const interrupted=this.#reconcilePause(media);','const interrupted=false;'],
  ['player.js','treat natural completion as an unsolicited pause','media.paused && !media.ended && !this.#pending && this.#status===\'playing\'','media.paused && !this.#pending && this.#status===\'playing\''],
  ['player.js','allow ended or progress to precede an already present native error','if (media.error) {','if (type === \'error\' && media.error) {'],
  ['player.js','accept malformed controller options',"    if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('Expected audio player options');",''],
  ['player.js','resume manual navigation from a failed native resource','const resume = !media.error && (this.#scrub?.resume ?? this.#intent); this.#load(id);','const resume = this.#scrub?.resume ?? this.#intent; this.#load(id);'],
  ['player.js','hide native failure on boundary navigation','if (id === null) { if(media.error||interrupted)this.#emit();return false; }','if (id === null) { if(interrupted)this.#emit();return false; }'],
  ['player.js','hide native interruption on boundary navigation','if (id === null) { if(media.error||interrupted)this.#emit();return false; }','if (id === null) { if(media.error)this.#emit();return false; }'],
  ['player.js','skip native failure reconciliation during public state publication','if(active && media.error) {','if(false) {'],
  ['player.js','publish a new error snapshot for duplicate native failures',"if(this.#error?.code!==reason.code || this.#status!=='error')this.#error=reason;",'this.#error=reason;'],
  ['player.js','coalesce explicit retry with an already failed pending attempt','if (this.#pending && !media.error) return this.#pending.promise;','if (this.#pending) return this.#pending.promise;'],
  ['player.js','ignore an undelivered native failure on explicit retry',"if (this.#status === 'error' || media.error) this.#load(this.#selected);","if (this.#status === 'error') this.#load(this.#selected);"],
  ['player.js','prefer play rejection over native failure','const reason = nativeError ? nativeFailure(nativeError.code) : error ?? nativeFailure(1);','const reason = error ?? (nativeError ? nativeFailure(nativeError.code) : nativeFailure(1));'],
  ['player.js','accept a resolved play on paused media','if (nativeError || error || this.#media.paused)','if (nativeError || error)'],
  ['player.js','misclassify native network failure as decode',"code:'network',message:'Audio network error',recoverable:true","code:'decode',message:'Audio decoding failed',recoverable:false"],
  ['player.js','mark decode failure recoverable',"code:'decode',message:'Audio decoding failed',recoverable:false","code:'decode',message:'Audio decoding failed',recoverable:true"],
  ['player.js','do not roll back default playback rate','media.defaultPlaybackRate=defaultBefore;',''],
  ['player.js','do not roll back active playback rate','media.playbackRate=before;',''],
  ['player.js','choose the later endpoint on equal seek distance','seconds-end<=start-seconds?end:start','seconds-end<start-seconds?end:start'],
  ['player.js','ignore confirmed native progress after a stalled resume','this.#buffering && confirmedPlayback(media,pending)','false'],
  ['player.js','count old playback as new progress','position>previous.position && end>previous.end','position>previous.position'],
  ['player.js','query native ranges before loadedmetadata','return media.readyState === 0 ? null : media.seekable;','return media.seekable;'],
  ['player.js','publish contradictory zero duration as a known recording length','const duration = active ? durationFromSample(media.duration,position,nativeSeekable?seekable.at(-1)?.end??0:null) : NaN;','const duration = active ? media.duration : NaN;'],
  ['player.js','interpret duration using a separate native sample from the published state','const duration = active ? durationFromSample(media.duration,position,nativeSeekable?seekable.at(-1)?.end??0:null) : NaN;','const duration = active ? effectiveDuration(media) : NaN;'],
  ['player.js','omit publication after a failed direct seek','try { media.currentTime=target; }\n    finally { this.#emit(); }','media.currentTime=target;this.#emit();'],
  ['player.js','omit publication after a failed stop seek',"} else this.#load(this.#selected);\n    } finally { this.#emit(); }","} else this.#load(this.#selected);\n    } finally {}\n    this.#emit();"],
  ['player.js','keep ready status when a pending stop seek fails',"if(this.#status!=='ended')this.#status='paused';\n        media.currentTime = ranges.start(0);","media.currentTime = ranges.start(0);"],
  ['player.js','reject representable native mixer quantization','Math.abs(actual-value)>volumeTolerance','actual!==value'],
  ['player.js','accept substantial native volume deviation','Math.abs(actual-value)>volumeTolerance','false'],
  ['player.js','accept nonzero silence or reduced full-volume endpoints','((value===0||value===1)?actual!==value:Math.abs(actual-value)>volumeTolerance)','Math.abs(actual-value)>volumeTolerance'],
  ['player.js','retain obsolete ended state after native seek completion',"if(this.#status==='ended' && !this.#intent && !media.ended)this.#status='paused';",''],
  ['player.js','treat a pending replay as paused seek completion',"if(this.#status==='ended' && !this.#intent && !media.ended)this.#status='paused';","if(this.#status==='ended' && !media.ended)this.#status='paused';"],
  ['player.js','prevent scrub resumption on contradictory zero duration','const duration=effectiveDuration(media);','const duration=media.duration;'],
  ['player.js','publish a stale native seeking flag after a terminal error',"seeking:active && this.#status!=='error' && !media.error && media.seeking",'seeking:active && media.seeking'],
  ['player.js','seek during scrub preview','session.time=player.#seekTarget(seconds,available);player.#emit();','session.time=player.#seekTarget(seconds,available);player.#audio().currentTime=session.time;player.#emit();'],
  ['player.js','leave an obsolete scrub preview active during public state publication','if(this.#scrub){\n      if(!nativeSeekable||nativeSeekable.length===0)this.#clearScrub();','if(false){\n      if(!nativeSeekable||nativeSeekable.length===0)this.#clearScrub();'],
  ['player.js','preview a scrub after native loss of seekability','if(media.error||!available||available.length===0){player.#emit();return;}',''],
  ['player.js','finish a scrub after native loss of seekability','if(media.error||!available||available.length===0)return;',''],
  ['player.js','discard original playback intent on navigation during scrub','const resume = !media.error && (this.#scrub?.resume ?? this.#intent); this.#load(id);','const resume = !media.error && this.#intent; this.#load(id);'],
  ['player.js','reassign an unchanged resolved media URL','else if(media.src!==url) media.src = url;','else media.src = url;'],
  ['player.js','restart a confirmed empty recording in repeat mode',"const next=effectiveDuration(media)===0&&this.#repeat!=='off'?null:this.#order.afterEnd(this.#selected,this.#repeat);","const next=this.#order.afterEnd(this.#selected,this.#repeat);"],
  ['player.js','misclassify successful native play at completion as abort',"    // Fulfillment is authoritative evidence that the current play request\n    // started. Very short media can already be at a native completion when\n    // the reaction runs. This is not an unsolicited pause or failed play.\n    if(!nativeError && !error && this.#media.paused && this.#media.ended){\n      attempt.resolve();this.#completeEnd(this.#media);return;\n    }\n",''],
  ['player.js','treat failed native play at completion as success',"if(!nativeError && !error && this.#media.paused && this.#media.ended){","if(this.#media.paused && this.#media.ended){"],
  ['player.js','reload a fully seekable repeated recording','if (!reuse) this.#load(next);','this.#load(next);'],
  ['playback-order.js','lose selected leader when replacing shuffle','next.unshift(selected);','next.push(selected);'],
  ['playback-order.js','wrap manual navigation when repeat is off',"if (repeat !== 'all') return null;",""],
  ['playlist.js','accept credentialed media URLs',' || parsed.username || parsed.password',''],
  ['playlist.js','read an expanding array length on each playlist iteration','for (let i = 0; i < length; i++) {','for (let i = 0; i < tracks.length; i++) {'],
  ['playlist.js','accept changed playlist length',"if(tracks.length!==length)throw new TypeError('Playlist length changed during normalization');",''],
  ['playlist.js','accept invalid playlist length',"if(!Number.isSafeInteger(length)||length<0||length>0xffffffff)throw new TypeError('Invalid playlist length');",''],
  ['playlist.js','accept duplicate occurrence IDs',"if (index.has(track.id)) throw new TypeError('Duplicate track ID');",""],
  ['playlist.js','allow mutation of a canonical track','const result = Object.freeze(track);','const result = track;'],
  ['playlist.js','allocate a playlist for an unchanged canonical track','if (this.#tracks[index] === normalized) return this;',''],
  ['playlist.js','rebuild the immutable index on metadata edits','next.#index = this.#index;','next.#index = new Map(this.#index);'],
  ['playlist.js','expose mutable tracks after a metadata edit','next.#tracks = Object.freeze(copy);','next.#tracks = copy;'],
  ['waveform.js','accept invalid PCM channel count',"if(!Number.isSafeInteger(channelCount)||channelCount<1||channelCount>0xffffffff)throw new TypeError('Expected PCM channels');",'if(channelCount===0)throw new TypeError(\'Expected PCM channels\');'],
  ['waveform.js','read an inherited PCM channel before checking ownership',"if(!Object.prototype.hasOwnProperty.call(channels,i))throw new TypeError('Expected equal-length Float32Array channels');\n    const channel = channels[i];","const channel = channels[i];\n    if(!Object.prototype.hasOwnProperty.call(channels,i))throw new TypeError('Expected equal-length Float32Array channels');"],
  ['waveform.js','ignore negative PCM peaks','Math.max(peak, Math.abs(sample))','Math.max(peak, sample)'],
  ['waveform.js','omit amplitude clipping','peaks[i] = Math.min(1, peak);','peaks[i] = peak;'],
  ['waveform.js','lose samples at fractional bin boundaries','Math.floor((i + 1) * length / count)','Math.floor(length / count) * (i + 1)'],
  ['waveform.js','ignore all channels except the first','for (const channel of inputs) {','for (const channel of inputs.slice(0,1)) {'],
  ['waveform.js','accept changed waveform lengths',"if (values.length !== length) throw new TypeError('Waveform length changed during normalization');",""],
  ['waveform-loader.js','let earlier host abort listeners block internal cancellation',
    "return signal&&typeof AbortSignal.any==='function'?AbortSignal.any([signal]):signal;",'return signal;'],
  ['waveform-loader.js','disable the default waveform deadline','const {timeoutMs=60_000,signal:caller}=options;','const {timeoutMs=null,signal:caller}=options;'],
  ['waveform-loader.js','retain deadline timer after completion','if(timer!==undefined)clearTimeout(timer);',''],
  ['waveform-loader.js','ignore strict PCM sample count before reading','frames/rate>maxDuration||frames*channels>maxSamples','frames/rate>maxDuration'],
  ['waveform-loader.js','ignore strict PCM duration before reading','frames/rate>maxDuration||frames*channels>maxSamples','frames*channels>maxSamples'],
  ['waveform-loader.js','accept unsupported RIFF size','view.getUint32(4,true)!==size-8','false'],
  ['waveform-loader.js','accept invalid signed 24-bit values','((value<<8)>>8)/8388608','value/8388608'],
  ['waveform-loader.js','send strict PCM mode to native decoder',"if(mode==='pcm-wav')return await readPcmWaveform(bytes,bins,maxDuration,maxSamples,signal);",''],
  ['waveform-loader.js','scan large native PCM synchronously','if(audio.length*audio.numberOfChannels<=analysisSampleBatch)return createWaveformPeaks(channels,bins);','return createWaveformPeaks(channels,bins);'],
  ['waveform-loader.js','release decoded scan admission before processing','return await readDecodedPeaks(audio,bins,signal);','return readDecodedPeaks(audio,bins,signal);'],
  ['waveform-loader.js','discard a previous native partial peak','peaks[bin]=Math.max(peaks[bin],partial);','peaks[bin]=partial;'],
  ['waveform-loader.js','re-read callback accessors after validating binding options',"  if(!options||typeof options!=='object'||Array.isArray(options))throw new TypeError('Expected a waveform provider');\n  // Validate exactly the callbacks this binding will use. Getters may\n  // return different values on subsequent reads or run host code.\n  const {load,onError}=options;\n  if(typeof load!=='function'||(onError!==undefined&&typeof onError!=='function'))throw new TypeError('Expected a waveform provider');","  if (!options || typeof options.load!=='function' || (options.onError!==undefined && typeof options.onError!=='function')) throw new TypeError('Expected a waveform provider');\n  const {load,onError}=options;"],
  ['waveform-loader.js','permit duplicate providers on one player',"if(boundPlayers.has(player))throw new DOMException('A waveform provider is already bound to this player','InvalidStateError');",''],
  ['waveform-loader.js','retain exclusive waveform ownership after disposal','boundPlayers.delete(player);unsubscribe();cancel();','unsubscribe();cancel();'],
  ['waveform-loader.js','ignore original caller cancellation when legacy event delivery is blocked','if(signal!==caller)checkAborted(caller);',''],
  ['waveform-loader.js','replace blocked caller abort reason with deadline timeout',"timer=setTimeout(()=>abort(caller?.aborted?abortReason(caller):new DOMException('Waveform analysis deadline exceeded','TimeoutError')),timeoutMs);","timer=setTimeout(()=>abort(new DOMException('Waveform analysis deadline exceeded','TimeoutError')),timeoutMs);"],
  ['waveform-loader.js','discard nonenumerable and inherited resource limit options',"const {bins=96,maxBytes=16*1024*1024,maxDuration=600,maxSamples=20_000_000,mode='native'}=options;","const {bins=96,maxBytes=16*1024*1024,maxDuration=600,maxSamples=20_000_000,mode='native'}={...options};"],
  ['waveform-loader.js','start more than two native analyses','if(activeAnalyses<activeLimit && waitingAnalyses.size===0){','if(true){'],
  ['waveform-loader.js','do not limit the waiting analysis queue','if(waitingAnalyses.size>=waitingLimit)throw','if(false)throw'],
  ['waveform-loader.js','retain canceled waiters in the admission queue','waitingAnalyses.delete(grant);',''],
  ['waveform-loader.js','reserve a granted slot after reentrant signal cleanup','activeAnalyses++;\n      try {\n        cleanup();','try {\n        cleanup();\n        activeAnalyses++;'],
  ['waveform-loader.js','retain a failed grant reservation','activeAnalyses--;\n        reject(error);','reject(error);'],
  ['waveform-loader.js','repeat grant cleanup during reentrant cancellation','if(cleaned)return;',''],
  ['waveform-loader.js','treat synthetic abort as queued analysis cancellation','if(!signal?.aborted)return;',''],
  ['waveform-loader.js','release an active Blob read slot on public cancellation','releaseAfterNative(nativeRead);ownsSlot=false;',''],
  ['waveform-loader.js','release admission between a successful Blob read and decode','try{bytes=await abortable(nativeRead,signal);}','try{bytes=await abortable(nativeRead,signal);releaseAnalysis();}'],
  ['waveform-loader.js','release an active decode slot on public cancellation','ownsSlot=false; // Native settlement now owns release.',''],
  ['waveform-loader.js','never release the slot after native decoder rejection','void native.then(releaseAnalysis,releaseAnalysis);','void native.then(releaseAnalysis,()=>{});'],
  ['waveform-loader.js','leak a slot on predecode cancellation or failure','} finally {if(ownsSlot)releaseAnalysis();}','} finally {}'],
  ['waveform-loader.js','read an admitted source after queued cancellation','ownsSlot=true;\n    checkAborted(signal);','ownsSlot=true;'],
  ['waveform-loader.js','wait for a noncooperative fetch after abort','await abortable(fetch(url, { credentials:\'same-origin\', ...(signal ? {signal} : {}) }),signal,discardResponse)','await fetch(url, { credentials:\'same-origin\', ...(signal ? {signal} : {}) })'],
  ['waveform-loader.js','leak a late response body','if(resolve)resolve(value);else discard?.(value);','if(resolve)resolve(value);'],
  ['waveform-loader.js','validate a response before observing queued cancellation','if(signal?.aborted){discardResponse(response);checkAborted(signal);}',''],
  ['waveform-loader.js','return completed peaks after public cancellation','checkCancellation();\n    return peaks;','return peaks;'],
  ['waveform-loader.js','let queued native rejection mask the caller abort reason','checkCancellation();throw error;','throw error;'],
  ['waveform-loader.js','accept partial HTTP response','response.status !== 200 || !body','!body'],
  ['waveform-loader.js','ignore declared content length',"Number(response.headers.get('content-length')) > maxBytes","false"],
  ['waveform-loader.js','starve task delivery while collecting fragmented responses','if(++reads===streamReadBatch){','if(false){'],
  ['waveform-loader.js','skip task budget for zero-byte chunks','if(++reads===streamReadBatch){','if(value.byteLength!==0&&++reads===streamReadBatch){'],
  ['waveform-loader.js','retain delayed task timer after stream cancellation','} finally {clearTimeout(timer);}','} finally {}'],
  ['waveform-loader.js','yield only a microtask instead of a task during stream collection','reads=0;\n        await yieldReadTask(signal);','reads=0;\n        await Promise.resolve();'],
  ['waveform-loader.js','yield before copying a producer-owned chunk',"      // Copy a received chunk before yielding to the task queue. A custom\n      // response producer can reuse its buffer as soon as its task runs.\n      if (value.byteLength !== 0) {\n        const required=length+value.byteLength;\n        // Bound capacity by the encoded byte limit and avoid retaining one\n        // allocation/reference per network chunk, however fragmented the stream.\n        if (required>buffer.byteLength) {\n          const next=new Uint8Array(Math.min(maxBytes,Math.max(required,buffer.byteLength*2,8192)));\n          next.set(buffer.subarray(0,length));buffer=next;\n        }\n        buffer.set(value,length);length=required;\n      }\n      // A producer can satisfy reads immediately without yielding to tasks.\n      // Let UI/timer abort delivery run even for zero-byte fragments. The\n      // wrapper also observes cancellation if a background timer is delayed.\n      if(++reads===streamReadBatch){\n        reads=0;\n        await yieldReadTask(signal);\n        checkAborted(signal);\n      }","      // A producer can satisfy reads immediately without yielding to tasks.\n      // Let UI/timer abort delivery run even for zero-byte fragments. The\n      // wrapper also observes cancellation if a background timer is delayed.\n      if(++reads===streamReadBatch){\n        reads=0;\n        await yieldReadTask(signal);\n        checkAborted(signal);\n      }\n      if (value.byteLength === 0) continue;\n      const required=length+value.byteLength;\n      // Bound capacity by the encoded byte limit and avoid retaining one\n      // allocation/reference per network chunk, however fragmented the stream.\n      if (required>buffer.byteLength) {\n        const next=new Uint8Array(Math.min(maxBytes,Math.max(required,buffer.byteLength*2,8192)));\n        next.set(buffer.subarray(0,length));buffer=next;\n      }\n      buffer.set(value,length);length=required;"],
  ['waveform-loader.js','drop byte offset during response collection','buffer.set(value,length);','buffer.set(value,0);'],
  ['waveform-loader.js','do not cancel an in-flight response read','const abort = () => { if(signal?.aborted)void reader.cancel(abortReason(signal)).catch(() => {}); };','const abort = () => {};'],
  ['waveform-loader.js','treat synthetic abort as actual native cancellation','const abort = () => {if(signal.aborted)callbacks.reject?.(abortReason(signal));};','const abort = () => callbacks.reject?.(abortReason(signal));'],
  ['waveform-loader.js','consume native operation abort listener on synthetic event',"else events?.addEventListener('abort', abort);","else events?.addEventListener('abort', abort,{once:true});"],
  ['waveform-loader.js','truncate a response on synthetic abort','if(signal?.aborted)void reader.cancel(abortReason(signal))','void reader.cancel(signal?.reason)'],
  ['waveform-loader.js','consume stream abort listener on synthetic event',"const abort = () => { if(signal?.aborted)void reader.cancel(abortReason(signal)).catch(() => {}); };\n  events?.addEventListener('abort',abort);","const abort = () => { if(signal?.aborted)void reader.cancel(abortReason(signal)).catch(() => {}); };\n  events?.addEventListener('abort',abort,{once:true});"],
  ['waveform-loader.js','do not release the reader lock','reader.releaseLock();',''],
  ['waveform-loader.js','ignore decoded duration limit','audio.duration>maxDuration || audio.length*audio.numberOfChannels>maxSamples','audio.length*audio.numberOfChannels>maxSamples'],
  ['waveform-loader.js','ignore channel count in decoded sample limit','audio.length*audio.numberOfChannels>maxSamples','audio.length>maxSamples'],
  ['waveform-loader.js','reject the inclusive sample limit','audio.length*audio.numberOfChannels>maxSamples','audio.length*audio.numberOfChannels>=maxSamples'],
  ['waveform-loader.js','allocate a stale analysis job after synchronous abort side effects','if(disposed||state!==player.state||!eligible||job)return;','if(disposed||!eligible||job)return;'],
  ['waveform-loader.js','ignore intervening deselection when the same occurrence is reselected','function observe(state=player.state) {','function observe(state=player.state) { state=player.state;'],
  ['waveform-loader.js','abort completed provider jobs','if(!old.settled)controller?.abort();','controller?.abort();'],
  ['waveform-loader.js','publish stale provider result after normalization','const peaks=normalizeWaveform(waveform);\n        if (!isCurrent(current)) return;','const peaks=normalizeWaveform(waveform);'],
  ['waveform-loader.js','trust overridable Blob size','size=sizeGetter.call(source);','size=source.size;'],
  ['waveform-loader.js','retain pending analysis across a resolved source change','if(job&&(!eligible||job.id!==track?.id||job.source!==source))cancel();','if(job&&(!eligible||job.id!==track?.id))cancel();'],
  ['waveform-loader.js','pass the relative track string instead of the resolved URL','load(track,controller.signal,source)','load(track,controller.signal,track.src)'],
  ['player.js','rebase the player when publishing waveform metadata','this.#playlist=playlist;this.#emit();','this.setPlaylist(playlist);'],
  ['player.js','retain generated waveform from a different source','if(origin!==undefined&&origin!==urls.get(track.id)?.url)','if(false)']
];

const workspace=mkdtempSync(join(tmpdir(),'audio-mutation-'));
let failed=false;
try {
  mkdirSync(join(workspace,'src'));mkdirSync(join(workspace,'test'));
  writeFileSync(join(workspace,'package.json'),JSON.stringify({type:'module'}));
  const originals=new Map();
  for(const name of readdirSync(join(root,'src')).filter(name=>name.endsWith('.js'))) {
    const source=readFileSync(join(root,'src',name),'utf8');
    originals.set(name,source);writeFileSync(join(workspace,'src',name),source);
  }
  const tests=readdirSync(join(root,'test')).filter(name=>name.endsWith('.test.js')).sort();
  if(!tests.length)throw Error('No core tests found');
  mkdirSync(join(workspace,'scripts'));
  copyFileSync(join(root,'scripts','media-fixture.mjs'),join(workspace,'scripts','media-fixture.mjs'));
  for(const name of tests)copyFileSync(join(root,'test',name),join(workspace,'test',name));
  const args=['--test','--test-reporter=tap',...tests.map(name=>join('test',name))];
  const env={...process.env};delete env.NODE_V8_COVERAGE;delete env.NODE_OPTIONS;
  function run(){return spawnSync(process.execPath,args,{cwd:workspace,env,encoding:'utf8',timeout:10000,maxBuffer:4*1024*1024});}
  const baseline=run();
  if(baseline.error||baseline.status!==0)throw Error('Unmutated suite must pass:\n'+(baseline.error??baseline.stdout+baseline.stderr));
  console.log('Baseline passed. Running '+mutants.length+' independent mutants.');
  let killed=0,survived=0,invalid=0;
  for(const [file,label,from,to] of mutants) {
    const original=originals.get(file);
    if(!original||from===to||original.split(from).length!==2) {
      console.error('INVALID '+file+': '+label+' (replacement not unique)');invalid++;continue;
    }
    const path=join(workspace,'src',file);
    writeFileSync(path,original.replace(from,()=>to));
    let result;
    try{result=run();}finally{writeFileSync(path,original);}
    const output=result.stdout+'\n'+result.stderr;
    // Do not score timeouts, import/syntax failures, or runner crashes as kills.
    if(!result.error&&result.status===1&&output.includes("code: 'ERR_ASSERTION'")) {
      killed++;console.log('KILLED '+file+': '+label);
    } else if(!result.error&&result.status===0) {
      survived++;console.error('SURVIVED '+file+': '+label);
    } else {
      invalid++;console.error('INCONCLUSIVE '+file+': '+label+'\n'+(result.error??(output.match(/(?:^|\n)not ok [^\n]*[\s\S]*?(?=\n(?:# Subtest:|1\.\.|# tests )|$)/)?.[0]?.slice(0,3200)??output.slice(-2200))));
    }
  }
  console.log(`Curated mutants: ${killed} killed, ${survived} survived, ${invalid} inconclusive/invalid, ${mutants.length} total.`);
  failed=killed!==mutants.length;
} finally {rmSync(workspace,{recursive:true,force:true});}
if(failed)process.exitCode=1;
