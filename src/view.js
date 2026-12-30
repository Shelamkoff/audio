import { createTimelineGraphic, setControlIcon } from './view-graphics.js';
import { createChoice } from './view-choice.js';
import { isReportedPlaybackFailure } from './player.js';

/** @typedef {import('./player.js').AudioPlayer} AudioPlayer */
/** @typedef {import('./player.js').PlayerState} PlayerState */
/** @typedef {import('./playlist.js').Track} Track */
/** @typedef {import('./player.js').ScrubSession} ScrubSession */
/** @typedef {import('./player.js').RepeatMode} RepeatMode */
/** @typedef {{play:string,pause:string,previous:string,next:string,seek:string,buffered:string,volume:string,mute:string,unmute:string,rate:string,repeat:string,repeatOff:string,repeatAll:string,repeatOne:string,shuffle:string,playlist:string,empty:string,untitled:string,live:string,loading:string,buffering:string,error:string,region:string,more:string,errorAborted:string,errorNetwork:string,errorDecode:string,errorUnsupported:string,errorNotAllowed:string,errorUnknown:string}} PlayerLabels */
/** @typedef {'auto'|'light'|'dark'} PlayerTheme */
/** @typedef {import('./view-graphics.js').WaveformScale} WaveformScale */
/** @typedef {{layout?:'compact'|'standard'|'playlist',timeline?:'waveform'|'progress',waveformScale?:WaveformScale,theme?:PlayerTheme,labels?:Partial<Record<keyof PlayerLabels,string|undefined>>,showArtwork?:boolean}} ViewOptions */
/** @typedef {{destroy():void,setTheme(theme:PlayerTheme):void}} AudioPlayerView */

/** @type {Readonly<PlayerLabels>} */
const defaults = Object.freeze({play:'Play',pause:'Pause',previous:'Previous track',next:'Next track',seek:'Seek',buffered:'Buffered',volume:'Volume',mute:'Mute',unmute:'Unmute',rate:'Playback speed',repeat:'Repeat',repeatOff:'Off',repeatAll:'All',repeatOne:'One',shuffle:'Shuffle',playlist:'Playlist',empty:'No audio tracks',untitled:'Untitled track',live:'Live',loading:'Loading audio…',buffering:'Buffering…',error:'Unable to complete audio action',region:'Audio player',more:'More controls',errorAborted:'Audio loading was aborted',errorNetwork:'Audio network error',errorDecode:'Audio decoding failed',errorUnsupported:'Audio source is unsupported',errorNotAllowed:'Playback requires permission or a user gesture',errorUnknown:'Audio playback failed'});
/** @param {number|null} seconds */
function formatTime(seconds) {
  if (seconds === null || !Number.isFinite(seconds)) return '–:––';
  const n = Math.floor(Math.max(0, seconds)), h = Math.floor(n / 3600), m = Math.floor(n / 60) % 60, s = n % 60;
  return (h > 0 ? h + ':' + String(m).padStart(2,'0') : String(m)) + ':' + String(s).padStart(2,'0');
}
/** @param {unknown} theme @returns {asserts theme is PlayerTheme} */
function validateTheme(theme) { if (theme !== 'auto' && theme !== 'light' && theme !== 'dark') throw new TypeError('Invalid player theme'); }
/** @param {ViewOptions} options */
function normalizeOptions(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('Expected view options');
  const {layout='playlist',timeline='waveform',waveformScale='relative',theme='auto',showArtwork=false,labels={}} = options;
  if (layout !== 'compact' && layout !== 'standard' && layout !== 'playlist') throw new TypeError('Invalid player layout');
  if (timeline !== 'waveform' && timeline !== 'progress') throw new TypeError('Invalid timeline');
  if (waveformScale !== 'relative' && waveformScale !== 'absolute') throw new TypeError('Invalid waveform scale');
  validateTheme(theme);
  if (typeof showArtwork !== 'boolean') throw new TypeError('Invalid showArtwork option');
  if (!labels || typeof labels !== 'object' || Array.isArray(labels)) throw new TypeError('Invalid player labels');
  const text = {...defaults};
  for (const key of /** @type {(keyof PlayerLabels)[]} */ (Object.keys(defaults))) {
    // ViewOptions is structural: a class may supply labels via getters.
    // Read only recognized fields and capture each value once.
    if (!(key in labels)) continue;
    const value = labels[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.trim() === '') throw new TypeError('Invalid label: ' + key);
    text[key] = value;
  }
  return {layout,timeline,waveformScale,theme,showArtwork,text};
}

/**
 * Find the longest subsequence of existing rows already in target order.
 * Keeping these nodes attached minimizes DOM moves for a keyed permutation.
 * @param {HTMLOListElement} list @param {readonly HTMLLIElement[]} ordered
 * @returns {Set<number>}
 */
function stableRowIndices(list,ordered) {
  const positions=new Map(Array.from(list.children,(node,i)=>[node,i]));
  /** @type {number[]} */ const tails=[];
  /** @type {number[]} */ const tailIndices=[];
  const predecessors=new Int32Array(ordered.length).fill(-1);
  for(let i=0;i<ordered.length;i++) {
    const item=ordered[i],position=item===undefined?undefined:positions.get(item);
    if(position===undefined)continue;
    let lo=0,hi=tails.length;
    while(lo<hi){const mid=lo+Math.floor((hi-lo)/2);if((tails[mid]??Infinity)<position)lo=mid+1;else hi=mid;}
    predecessors[i]=tailIndices[lo-1]??-1;
    tails[lo]=position;tailIndices[lo]=i;
  }
  const stable=new Set();
  let index=tailIndices[tailIndices.length-1]??-1;
  while(index>=0){stable.add(index);index=predecessors[index]??-1;}
  return stable;
}

/**
 * A native range can serialize its value to fewer significant digits than
 * the controller's double. Remember the actual readback for the last
 * assignment, but never confuse a user edit with that representation.
 * @param {HTMLInputElement} input
 */
function createRangeSync(input) {
  let requested=NaN,effective=NaN,lastMinimum=NaN,lastMaximum=NaN;
  /** @param {number} target @param {number} minimum @param {number} maximum */
  return (target,minimum,maximum)=>{
    const current=input.valueAsNumber;
    if(current===target)return current;
    if(target===requested&&current===effective&&minimum===lastMinimum&&maximum===lastMaximum)return current;
    input.value=String(target);
    requested=target;effective=input.valueAsNumber;lastMinimum=minimum;lastMaximum=maximum;
    return effective;
  };
}

/** @typedef {{onError:((error:unknown)=>void)|null}} ActionReport */
/** @param {unknown} result @param {ActionReport} report */
function observeAction(result,report) {
  // Promise reactions keep only a detachable report cell, not a view whose
  // owner may have gone away while native playback remains pending.
  void Promise.resolve(result).then(()=>{report.onError=null;},error=>{
    const handler=report.onError;report.onError=null;handler?.(error);
  });
}

/** @typedef {{target:HTMLElement|null,dispose:(()=>void)|null}} ViewLifetime */
/** @param {ViewLifetime} lifetime @returns {AudioPlayerView} */
function viewHandle(lifetime) {
  // Retaining the public handle after destroy must not retain the mounting
  // scope, player, detached DOM nodes or host document.
  return Object.freeze({
    destroy(){const dispose=lifetime.dispose;lifetime.dispose=null;lifetime.target=null;dispose?.();},
    /** @param {PlayerTheme} nextTheme */
    setTheme(nextTheme){validateTheme(nextTheme);if(!lifetime.target)throw new DOMException('View is destroyed','InvalidStateError');lifetime.target.dataset.theme=nextTheme;}
  });
}

/**
 * Mount an independent DOM representation of the headless player. The host
 * remains responsible for destroying the player and revoking Blob URLs.
 * @param {HTMLElement} holder
 * @param {AudioPlayer} player
 * @param {ViewOptions} [options]
 * @returns {AudioPlayerView}
 */
export function mountAudioPlayer(holder, player, options = {}) {
  if (!holder || holder.nodeType !== 1 || typeof holder.append !== 'function') throw new TypeError('Expected a DOM holder');
  if (!player || typeof player.subscribe !== 'function' || typeof player.play !== 'function') throw new TypeError('Expected an audio player');
  if (player.state.status === 'destroyed') throw new DOMException('Player is destroyed','InvalidStateError');
  const {layout,timeline:timelineMode,waveformScale,theme,showArtwork,text} = normalizeOptions(options);
  const doc = holder.ownerDocument;
  /** @template {keyof HTMLElementTagNameMap} K @param {K} tag @param {string} [className] @returns {HTMLElementTagNameMap[K]} */
  function element(tag,className) { const node=doc.createElement(tag); if (className) node.className=className; return node; }
  /** @param {string} label @param {string} [className] */
  function button(label,className='') { const node=element('button','audio-player__button '+className); node.type='button'; node.textContent=label; node.setAttribute('aria-label',label); return node; }
  /** @param {HTMLButtonElement} node @param {string} label */
  function relabel(node,label) { if (node.textContent!==label) { node.textContent=label; node.setAttribute('aria-label',label); } }
  /** @param {string} label @param {import('./view-graphics.js').ControlIcon} icon @param {string} [className] */
  function iconButton(label,icon,className='') { const node=button(label,'audio-player__icon '+className); node.title=label; setControlIcon(node,icon); return node; }
  /** @param {HTMLButtonElement} node @param {string} label @param {import('./view-graphics.js').ControlIcon} icon */
  function updateIcon(node,label,icon) { if(node.title!==label){node.setAttribute('aria-label',label);node.title=label;} setControlIcon(node,icon); }
  /** @param {string} label @param {string} className */
  function slider(label,className) {
    const node=element('input',className); node.type='range'; node.setAttribute('aria-label',label);
    // These are view controls, not host form fields. In particular a native
    // form reset must never overwrite the controller's authoritative values.
    node.setAttribute('form','');
    return node;
  }
  const root=element('section','audio-player audio-player--'+layout); root.setAttribute('role','region'); root.setAttribute('aria-label',text.region); root.dataset.theme=theme;
  const primary=element('div','audio-player__primary');
  const lead=element('div','audio-player__lead');
  const main=element('div','audio-player__main');
  const utilities=element('div','audio-player__utilities');
  const play=iconButton(text.play,'play','audio-player__button--primary');
  const artwork=element('img','audio-player__artwork'); artwork.alt=''; artwork.hidden=true; artwork.decoding='async'; artwork.referrerPolicy='no-referrer';
  const metadata=element('div','audio-player__metadata'); const title=element('div','audio-player__title'); const artist=element('div','audio-player__artist'); metadata.append(title,artist); lead.append(artwork,play); main.append(metadata);
  const timeline=element('div','audio-player__timeline');
  const progress=element('progress','audio-player__buffer'); progress.setAttribute('aria-label',text.buffered); progress.max=1; progress.value=0;
  const seek=slider(text.seek,'audio-player__seek'); seek.min='0'; seek.max='1'; seek.step='any'; seek.value='0'; seek.disabled=true;
  // Native range remains focusable and accepts assistive input, but the
  // surrounding surface owns pointer hit testing. Touch defaults on a native
  // range may emit another input after pointerup, even if pointerdown was canceled.
  seek.style.pointerEvents='none';
  const seekArea=element('div','audio-player__seek-area');
  const graphic=createTimelineGraphic(doc,waveformScale);
  const progressRail=element('div','audio-player__progress-rail'); progressRail.setAttribute('aria-hidden','true');
  seekArea.append(graphic.element,progressRail,seek);
  const times=element('div','audio-player__times'); const elapsed=element('span'); const duration=element('span'); times.append(elapsed,duration); timeline.append(progress,seekArea,times); main.append(timeline);
  const transport=element('div','audio-player__transport'); const previous=iconButton(text.previous,'previous'); const next=iconButton(text.next,'next'); transport.append(previous,next);
  const settings=element('div','audio-player__settings');
  const shuffle=button(text.shuffle); shuffle.setAttribute('aria-pressed','false');
  const repeat=button(text.repeat+': '+text.repeatOff);
  const mute=iconButton(text.mute,'volume'); mute.setAttribute('aria-pressed','false');
  const volume=slider(text.volume,'audio-player__volume'); volume.min='0'; volume.max='1'; volume.step='any'; volume.value='1';
  const syncSeek=createRangeSync(seek),syncVolume=createRangeSync(volume);
  const rate=createChoice(doc,text.rate,value=>run(()=>player.setPlaybackRate(Number(value))));
  const rates=[.5,.75,1,1.25,1.5,1.75,2];
  const rateOptions=rates.map(value=>({value:String(value),label:value+'×'}));
  rate.element.classList.add('audio-player__rate-wrap');rate.trigger.classList.add('audio-player__rate');
  const volumeGroup=element('div','audio-player__volume-group'); volumeGroup.append(mute,volume); settings.append(transport,shuffle,repeat,volumeGroup);
  const more=iconButton(text.more,'more'); more.setAttribute('aria-expanded','false');
  utilities.append(rate.element); if (layout==='compact') { utilities.append(more); settings.hidden=true; }
  primary.append(lead,main,utilities);
  const status=element('div','audio-player__status'); status.setAttribute('role','status'); status.hidden=true;
  const playlist=element('div','audio-player__playlist'); const listHeading=element('div','audio-player__list-heading'); listHeading.textContent=text.playlist;
  const list=element('ol','audio-player__list'); list.setAttribute('aria-label',text.playlist); playlist.append(listHeading,list);
  root.append(primary,settings,status); if (layout==='playlist') root.append(playlist);
  const abort=new (doc.defaultView?.AbortController ?? AbortController)(); const eventOptions={signal:abort.signal};
  /** @type {Map<string,{item:HTMLLIElement,button:HTMLButtonElement,icon:HTMLSpanElement,name:HTMLSpanElement,author:HTMLSpanElement,time:HTMLSpanElement,label:string,track:Track|null}>} */ const rows=new Map();
  /** @type {PlayerState|null} */ let previousState=null;
  /** @type {{ranges:PlayerState['buffered'],duration:number|null,minimum:number,maximum:number,canSeek:boolean,useWave:boolean}|null} */
  let bufferPresentation=null;
  /** @type {string|null} */ let artworkUrl=null;
  /** @type {string|null} */ let selectedId=null;
  let disposed=false;
  let localError='';
  let sourceRevision=0;
  /** @type {ActionReport|null} */ let pendingAction=null;
  let startingScrub=false,startCancelled=false;
  /** @type {{pointerId:number,trackButtons:boolean,session:ScrubSession}|{pointerId:null,session:ScrubSession,keys:Set<string>}|null} */ let gesture=null;
  function detachGesture() {
    if(startingScrub)startCancelled=true;
    const old=gesture; gesture=null;
    if(old && old.pointerId!==null && seekArea.hasPointerCapture(old.pointerId)) seekArea.releasePointerCapture(old.pointerId);
    delete seekArea.dataset.dragging;
    return old;
  }
  function canStartScrub() {
    return !disposed&&!seek.disabled&&seek.isConnected&&seek.matches(':focus');
  }
  /** @returns {ScrubSession|null} */
  function startScrub() {
    if(startingScrub||!canStartScrub())return null;
    startingScrub=true;startCancelled=false;
    try {
      const session=player.beginScrub();
      // beginScrub synchronously notifies application listeners before it
      // returns its handle. Blur, removal or destruction can occur there.
      if(!session.active)return null;
      if(startCancelled||!canStartScrub()) {
        if(disposed)void session.cancel().catch(()=>{});else run(()=>session.cancel());
        return null;
      }
      return session;
    } finally {startingScrub=false;startCancelled=false;}
  }
  /** @param {PointerEvent} event */
  function pointerTime(event) {
    const rect=(seekArea.dataset.timeline==='waveform'?graphic.element:progressRail).getBoundingClientRect();
    const min=Number(seek.min), max=Number(seek.max);
    return min+(max-min)*Math.max(0,Math.min(1,(event.clientX-rect.left)/Math.max(1,rect.width)));
  }
  /** @param {boolean} commit */
  function finishGesture(commit) {
    const old=detachGesture();
    if(old)run(()=>commit?old.session.commit():old.session.cancel());
  }
  /** @param {HTMLElement} node @param {string} value */
  function setText(node,value) { if(node.textContent!==value)node.textContent=value; }
  /** @param {HTMLElement} node @param {string} name @param {string} value */
  function setAttribute(node,name,value) { if(node.getAttribute(name)!==value)node.setAttribute(name,value); }
  /** @param {HTMLElement} node @param {boolean} value */
  function setHidden(node,value) { if(node.hidden!==value)node.hidden=value; }
  /** @param {HTMLButtonElement|HTMLInputElement} node @param {boolean} value */
  function setDisabled(node,value) { if(node.disabled!==value)node.disabled=value; }
  /** @param {HTMLElement} node @param {string} name @param {string} value */
  function setStyle(node,name,value) { if(node.style.getPropertyValue(name)!==value)node.style.setProperty(name,value); }
  /** @param {HTMLElement} input @param {number} fraction */
  function fillRange(input,fraction) {
    setStyle(input,'--_audio-range-value',Math.max(0,Math.min(1,fraction))*100+'%');
  }
  /** @param {unknown} error */
  function onError(error) {
    // Native play rejections are published by the controller itself. Do
    // not replay a rejected old attempt as a local error after a host retry
    // of the same source, or overwrite the controller's current message.
    if (disposed || isReportedPlaybackFailure(error) || (error && typeof error==='object' && 'name' in error && error.name==='AbortError')) return;
    update(player.state);if(disposed)return;localError=text.error;updateStatus(player.state);
  }
  function clearAction() {
    if(pendingAction)pendingAction.onError=null;
    pendingAction=null;
  }
  /** @param {()=>unknown} action @param {boolean} [mayNavigate] */
  function run(action,mayNavigate=false) {
    if(disposed)return;
    clearAction();localError='';
    /** @type {ActionReport} */ const report={onError:null};pendingAction=report;
    const before=sourceRevision;
    try {
      const result=action();
      // A transport command may select one new source itself. Any further
      // synchronous transition belongs to the host, not the failed command.
      if(!disposed&&pendingAction===report&&sourceRevision-before<=(mayNavigate?1:0)) {
        const revision=sourceRevision,target=player.state.currentTrack,source=player.state.currentSource;
        report.onError=error=>{
          const current=player.state.currentTrack;
          if(pendingAction===report&&sourceRevision===revision&&current?.id===target?.id&&player.state.currentSource===source)onError(error);
        };
      }
      observeAction(result,report);
    } catch(error) {
      if(pendingAction===report&&sourceRevision-before<=(mayNavigate?1:0)){clearAction();onError(error);}
    }
    if(!disposed)updateStatus(player.state);
  }
  /** @param {PlayerState} state */
  function updateStatus(state) {
    const errors={aborted:text.errorAborted,network:text.errorNetwork,decode:text.errorDecode,unsupported:text.errorUnsupported,'not-allowed':text.errorNotAllowed,unknown:text.errorUnknown};
    const message=state.error ? errors[state.error.code] : localError || (state.buffering ? text.buffering : state.status==='loading' ? text.loading : '');
    setText(status,message);setHidden(status,message==='');
  }
  function treeFocus() {
    const tree=list.getRootNode();
    return 'activeElement' in tree?/** @type {Document|ShadowRoot} */ (tree).activeElement:null;
  }
  function enclosingShadowFocus() {
    /** @type {{root:ShadowRoot,element:Element|null}[]} */ const path=[];
    let tree=list.getRootNode();
    while('host' in tree){
      tree=(/** @type {ShadowRoot} */ (tree)).host.getRootNode();
      if('host' in tree){
        const root=/** @type {ShadowRoot} */ (tree);
        path.push({root,element:root.activeElement});
      }
    }
    return path;
  }
  /** @param {PlayerState} state */
  function rebuildList(state) {
    const oldTracks=previousState?.playlist.tracks;
    const tracks=state.playlist.tracks;
    const structural=!oldTracks || oldTracks.length!==tracks.length || tracks.some((track,i)=>track.id!==oldTracks[i]?.id);
    const focused=treeFocus(), documentFocus=doc.activeElement;
    const focusedId=focused && list.contains(focused) && 'dataset' in focused ? /** @type {HTMLElement} */ (focused).dataset.trackId : undefined;
    const hadDocumentFocus=Boolean(structural&&focusedId&&doc.hasFocus());
    const enclosingFocus=structural&&focusedId?enclosingShadowFocus():[];
    /** @type {HTMLLIElement[]|null} */ const ordered=structural?[]:null;
    const retained=structural?new Set():null;
    for (const track of tracks) {
      let row=rows.get(track.id);
      if (!row) {
        const item=element('li'); const control=button('','audio-player__track'); control.dataset.trackId=track.id;
        const icon=element('span','audio-player__track-icon'); icon.setAttribute('aria-hidden','true'); setControlIcon(icon,'play');
        const label=element('span','audio-player__track-label'); const name=element('span','audio-player__track-title');
        const author=element('span','audio-player__track-artist'); label.append(name,author);
        const time=element('span','audio-player__track-time'); time.hidden=true;
        control.append(icon,label,time); item.append(control);
        row={item,button:control,icon,name,author,time,label:'',track:null}; rows.set(track.id,row);
      }
      retained?.add(track.id);
      // Canonical immutable track records survive playlist edits and moves.
      // Do not touch the DOM of retained rows with unchanged metadata. The
      // selected/previously selected rows are synchronized by update().
      if(row.track!==track) {
        const name=track.title||text.untitled, artist=track.artist||'';
        if(row.track===null || (row.track.title||text.untitled)!==name || (row.track.artist||'')!==artist) {
          setText(row.name,name);setText(row.author,artist);setHidden(row.author,!artist);
          row.label=artist?name+' — '+artist:name;
          const current=state.currentTrack?.id===track.id;
          syncRow(track.id,current,current&&(state.status==='playing'||state.playPending),state.duration);
        }
        row.track=track;
      }
      ordered?.push(row.item);
    }
    if (ordered&&retained) {
      // A host can redirect focus to a focusable shadow host itself. Its
      // retargeted activeElement path is identical to the descendant's old
      // path. Observe the actual focus destination only during DOM edits,
      // not during the view's own subsequent restoration.
      /** @type {Set<Document|ShadowRoot>} */ const focusRoots=new Set();
      if(focusedId){
        focusRoots.add(doc);
        for(const {root} of enclosingFocus)focusRoots.add(root);
        const tree=list.getRootNode();
        if('activeElement' in tree)focusRoots.add(/** @type {Document|ShadowRoot} */ (tree));
      }
      /** @type {{root:Document|ShadowRoot|null,element:Element|null}} */ const editFocus={root:null,element:null};
      /** @param {Event} event */
      function rememberFocus(event){
        const root=/** @type {Document|ShadowRoot} */ (event.currentTarget);
        const element=root.activeElement;
        if(element!==null&&element===event.target){
          editFocus.root=root;editFocus.element=element;
        }
      }
      try {
        for(const root of focusRoots)root.addEventListener('focusin',rememberFocus,true);
        if(ordered.length===0){rows.clear();list.replaceChildren();}
        else {
          for(const [id,row] of rows)if(!retained.has(id)){
            rows.delete(id);row.item.remove();if(disposed)return;
          }
          if(list.childElementCount===0){
            const fragment=doc.createDocumentFragment();for(const item of ordered)fragment.append(item);
            list.append(fragment);
          }else{
            const stable=stableRowIndices(list,ordered);
            /** @type {HTMLLIElement|null} */ let anchor=null;
            for(let i=ordered.length-1;i>=0;i--){
              const item=ordered[i];if(!item)continue;
              if(!stable.has(i)&&(item.parentNode!==list||item.nextSibling!==anchor)){
                list.insertBefore(item,anchor);if(disposed)return;
              }
              anchor=item;
            }
          }
        }
      }finally{
        for(const root of focusRoots)root.removeEventListener('focusin',rememberFocus,true);
      }
      // Inactive embedded documents can retain a local activeElement. Do
      // not move focus into a frame that the host left during the DOM edit.
      if (focusedId && hadDocumentFocus && doc.hasFocus() && !disposed && state.status!=='destroyed') {
        const currentFocus=treeFocus(), outerFocus=doc.activeElement;
        // Restore only focus lost through moving/removing a row. Do not steal
        // focus that a synchronous host blur handler moved to another control.
        const lost=!currentFocus||currentFocus===doc.body||currentFocus===doc.documentElement;
        const outerLost=!outerFocus||outerFocus===documentFocus||outerFocus===doc.body||outerFocus===doc.documentElement;
        // A shared outer host can conceal a focus change to a sibling
        // shadow tree or enclosing control. Compare each intermediate root,
        // including closed roots reached from the owning tree via its host.
        const enclosingLost=enclosingFocus.every(({root,element})=>root.activeElement===null||root.activeElement===element);
        const redirected=editFocus.root!==null&&editFocus.root.activeElement===editFocus.element;
        if(lost&&outerLost&&enclosingLost&&!redirected) {
          const selected=state.currentTrack?.id;
          const target=rows.get(focusedId)?.button ?? (selected===undefined?undefined:rows.get(selected)?.button) ?? (play.disabled?rate.trigger:play);
          target.focus({preventScroll:true});
        }
      }
    }
  }
  /** @param {string} id @param {boolean} current @param {boolean} playing @param {number|null} seconds */
  function syncRow(id,current,playing,seconds) {
    const row=rows.get(id);if(!row)return;
    if(current && row.button.getAttribute('aria-current')!=='true')row.button.setAttribute('aria-current','true');
    else if(!current && row.button.hasAttribute('aria-current'))row.button.removeAttribute('aria-current');
    setControlIcon(row.icon,playing?'pause':'play');
    const label=(playing?text.pause:text.play)+': '+row.label;
    if(row.button.getAttribute('aria-label')!==label)row.button.setAttribute('aria-label',label);
    setHidden(row.time,!current||seconds===null);
    const value=current&&seconds!==null?formatTime(seconds):'';
    if(row.time.textContent!==value)row.time.textContent=value;
  }
  /** @param {PlayerState} state */
  function update(state) {
    if (disposed) return;
    if(gesture && !gesture.session.active)detachGesture();
    const track=state.currentTrack, destroyed=state.status==='destroyed', available=track!==null && !destroyed;
    if(previousState&&(previousState.currentTrack?.id!==track?.id||previousState.currentSource!==state.currentSource)) {
      sourceRevision++;localError='';
      if(pendingAction?.onError)clearAction();
    }
    const playing=state.status==='playing'||state.playPending;
    const lifecycleChanged=previousState===null||(previousState.status==='destroyed')!==destroyed;
    const playingChanged=previousState===null||(previousState.status==='playing'||previousState.playPending)!==playing;
    if (previousState?.currentTrack!==track || previousState===null) {
      setText(title,track ? track.title || text.untitled : text.empty);
      setText(artist,track ? [track.artist,track.album].filter(Boolean).join(' · ') : '');
      setHidden(artist,!artist.textContent);
    }
    const url=showArtwork?state.currentArtwork:null;
    if (url!==artworkUrl) { artworkUrl=url; artwork.hidden=url===null; if (url===null) artwork.removeAttribute('src'); else artwork.src=url; }
    // These controls are owned by the view, unlike native input values.
    // Time-only snapshots need not even read their unchanged DOM state.
    if(playingChanged)updateIcon(play,playing?text.pause:text.play,playing?'pause':'play');
    if(lifecycleChanged||(previousState?.currentTrack!==null)!==(track!==null))setDisabled(play,!available);
    if(lifecycleChanged)setDisabled(more,destroyed);
    if(lifecycleChanged||previousState?.canPrevious!==state.canPrevious)setDisabled(previous,!state.canPrevious||destroyed);
    if(lifecycleChanged||previousState?.canNext!==state.canNext)setDisabled(next,!state.canNext||destroyed);
    const range=state.seekable.length===1 ? state.seekable[0] : undefined;
    // A finite contiguous native range is usable even if the full length
    // is unknown. Its endpoint bounds the rail, not the recording length.
    // Live and discontinuous media still have no interactive rail in v1.
    const canSeek=available && !state.isLive && range!==undefined && range.end>range.start && state.status!=='error';
    if(gesture && !canSeek)finishGesture(false);
    if(disposed)return;
    const waveform=track?.waveform;
    const useWave=timelineMode==='waveform' && waveform!==undefined && canSeek && range!==undefined && state.duration!==null && state.duration>0 && range.start===0 && range.end>=state.duration;
    setAttribute(seekArea,'data-timeline',useWave?'waveform':'progress');
    setHidden(progressRail,useWave);
    const position=state.scrubTime??state.currentTime;
    graphic.update(useWave?waveform:undefined,useWave&&state.duration?position/state.duration:0);
    setDisabled(seek,!canSeek);
    const minimum=canSeek&&range?range.start:0;
    const maximum=canSeek&&range?(useWave&&state.duration!==null?state.duration:range.end):1;
    const seekValue=canSeek?Math.max(minimum,Math.min(position,maximum)):0;
    setAttribute(seek,'min',String(minimum));setAttribute(seek,'max',String(maximum));
    const actualSeek=syncSeek(seekValue,minimum,maximum);
    fillRange(seekArea,(actualSeek-minimum)/(maximum-minimum));
    const currentText=formatTime(position),durationText=state.isLive?text.live:formatTime(state.duration);
    setText(elapsed,currentText);setText(duration,durationText);
    setAttribute(seek,'aria-valuetext',currentText+' / '+durationText);
    // Buffer geometry depends on immutable ranges and timeline bounds,
    // not on the moving playhead. Recompute only when those inputs change.
    const priorBuffer=bufferPresentation;
    if(!priorBuffer||priorBuffer.ranges!==state.buffered||priorBuffer.duration!==state.duration||
      priorBuffer.minimum!==minimum||priorBuffer.maximum!==maximum||
      priorBuffer.canSeek!==canSeek||priorBuffer.useWave!==useWave){
      const bufferMax=state.duration!==null&&state.duration>0?state.duration:1;
      if(progress.max!==bufferMax)progress.max=bufferMax;
      const bufferValue=Math.min(bufferMax,state.buffered.reduce((sum,r)=>sum+Math.max(0,r.end-r.start),0));
      if(progress.value!==bufferValue)progress.value=bufferValue;
      setHidden(progress,useWave||state.duration===null||state.duration<=0||bufferValue>=bufferMax);
      let bufferEnd=range?.start??0;
      if(canSeek && range)for(const buffered of state.buffered){if(buffered.start>bufferEnd)break;bufferEnd=Math.max(bufferEnd,buffered.end);}
      const bufferFraction=canSeek&&range?Math.max(0,Math.min(1,(bufferEnd-range.start)/(maximum-range.start))):0;
      setStyle(seekArea,'--_audio-buffer-value',bufferFraction>=1?'0%':bufferFraction*100+'%');
      bufferPresentation={ranges:state.buffered,duration:state.duration,minimum,maximum,canSeek,useWave};
    }
    if(lifecycleChanged){setDisabled(shuffle,destroyed);setDisabled(repeat,destroyed);setDisabled(mute,destroyed);setDisabled(volume,destroyed);}
    if(previousState?.shuffle!==state.shuffle)setAttribute(shuffle,'aria-pressed',String(state.shuffle));
    if(previousState?.repeat!==state.repeat){
      const modes={off:text.repeatOff,all:text.repeatAll,one:text.repeatOne};
      relabel(repeat,text.repeat+': '+modes[state.repeat]);setAttribute(repeat,'data-active',String(state.repeat!=='off'));
    }
    if(previousState?.muted!==state.muted){
      setControlIcon(mute,state.muted?'muted':'volume');setAttribute(mute,'title',state.muted?text.unmute:text.mute);setAttribute(mute,'aria-pressed',String(state.muted));
    }
    // A native volume input may have changed without a controller snapshot
    // change (e.g. a rejected setter); always reconcile its actual value.
    syncVolume(state.volume,0,1);fillRange(volume,state.volume);
    if(previousState?.playbackRate!==state.playbackRate || lifecycleChanged) {
      const value=String(state.playbackRate);
      rate.update(rates.includes(state.playbackRate)?rateOptions:[...rateOptions,{value,label:value+'×'}].sort((a,b)=>Number(a.value)-Number(b.value)),value,destroyed);
    }
    if(disposed)return;
    if (layout==='playlist') {
      if (previousState?.playlist!==state.playlist) rebuildList(state);
      if(disposed)return;
      const selectionChanged=selectedId!==(track?.id??null);
      if(selectionChanged){if(selectedId!==null)syncRow(selectedId,false,false,null);selectedId=track?.id??null;}
      // rebuildList already synchronizes newly created and relabeled rows.
      if(selectedId!==null&&(selectionChanged||playingChanged||previousState?.duration!==state.duration))syncRow(selectedId,true,playing,state.duration);
    }
    if (previousState?.status!==state.status || previousState?.error!==state.error) localError='';
    updateStatus(state); previousState=state;
  }
  more.addEventListener('click',()=>{settings.hidden=!settings.hidden;more.setAttribute('aria-expanded',String(!settings.hidden));},eventOptions);
  play.addEventListener('click',()=>run(()=>player.state.status==='playing'||player.state.playPending ? player.pause():player.play()),eventOptions);
  previous.addEventListener('click',()=>run(()=>player.previous(),true),eventOptions);
  next.addEventListener('click',()=>run(()=>player.next(),true),eventOptions);
  // The pointer surface owns gestures. The separately focusable range
  // continues to receive keyboard and assistive-technology input.
  seekArea.addEventListener('pointerdown',event=>{
    if(event.defaultPrevented||seek.disabled||event.button!==0)return;
    if(!event.isPrimary||gesture){event.preventDefault();return;}
    event.preventDefault();delete seekArea.dataset.keyboard;seekArea.dataset.pointer='true';seek.focus({preventScroll:true});
    try {
      const session=startScrub();
      if(!session)return;
      const trackButtons=event.pointerType==='mouse' && (event.buttons&1)!==0;
      gesture={pointerId:event.pointerId,trackButtons,session};seekArea.dataset.dragging='true';
      seekArea.setPointerCapture(event.pointerId);session.preview(pointerTime(event));
    } catch(error){finishGesture(false);onError(error);}
  },eventOptions);
  seekArea.addEventListener('pointermove',event=>{
    if(gesture?.pointerId!==event.pointerId)return;
    // Chorded releases produce pointermove instead of pointerup. Never let
    // a remaining secondary button commit a seek at a later position.
    if(gesture.trackButtons && (event.buttons&1)===0){finishGesture(false);return;}
    if(event.defaultPrevented)return;
    try{gesture.session.preview(pointerTime(event));}catch(error){finishGesture(false);onError(error);}
  },eventOptions);
  seekArea.addEventListener('pointerup',event=>{
    if(gesture?.pointerId!==event.pointerId)return;
    try{gesture.session.preview(pointerTime(event));finishGesture(true);}catch(error){finishGesture(false);onError(error);}
  },eventOptions);
  seekArea.addEventListener('pointercancel',event=>{if(gesture?.pointerId===event.pointerId)finishGesture(false);},eventOptions);
  seekArea.addEventListener('lostpointercapture',event=>{if(gesture?.pointerId===event.pointerId)finishGesture(false);},eventOptions);
  doc.defaultView?.addEventListener('blur',()=>finishGesture(false),eventOptions);
  seek.addEventListener('blur',()=>{delete seekArea.dataset.pointer;delete seekArea.dataset.keyboard;finishGesture(false);},eventOptions);
  seek.addEventListener('input',()=>{
    if(gesture)return;
    run(()=>{
      const before=player.state;
      player.seek(seek.valueAsNumber);
      // A successful native seek can leave the actual position unchanged.
      // No new snapshot is emitted, but the initiating input was edited.
      if(!disposed&&player.state===before)update(before);
    });
  },eventOptions);
  seek.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.isComposing||event.keyCode===229)return;
    // Escape belongs to the active scrub, not an enclosing editor/dialog.
    if(event.key==='Escape'&&gesture){event.preventDefault();event.stopPropagation();finishGesture(false);return;}
    if (seek.disabled || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const min=Number(seek.min), max=Number(seek.max), value=seek.valueAsNumber;
    let target;
    switch(event.key) {
      case 'Home': target=min; break;
      case 'End': target=max; break;
      case 'ArrowLeft': case 'ArrowDown': target=value-5; break;
      case 'ArrowRight': case 'ArrowUp': target=value+5; break;
      case 'PageDown': target=value-(max-min)/10; break;
      case 'PageUp': target=value+(max-min)/10; break;
      default: return;
    }
    event.preventDefault();
    // Key autorepeat shares the preview transaction and commits on release.
    if(gesture && gesture.pointerId!==null)return;
    if(!gesture && event.repeat)return; // A canceled held key must not restart.
    // Preventing native range navigation can prevent Firefox from updating
    // :focus-visible after pointer focus. Track handled keyboard input here.
    delete seekArea.dataset.pointer;seekArea.dataset.keyboard='true';
    try {
      if(!gesture) {
        const session=startScrub();
        if(!session)return;
        gesture={pointerId:null,session,keys:new Set()};
        seekArea.dataset.dragging='true';
      }
      if(gesture.pointerId===null) {
        gesture.keys.add(event.key);
        gesture.session.preview(Math.max(min,Math.min(max,target)));
      }
    } catch(error){finishGesture(false);onError(error);}
  },eventOptions);
  seek.addEventListener('keyup',event=>{
    if(gesture?.pointerId!==null || !gesture.keys.delete(event.key))return;
    event.preventDefault();if(gesture.keys.size===0)finishGesture(true);
  },eventOptions);
  volume.addEventListener('input',()=>run(()=>{
    player.setVolume(volume.valueAsNumber);
    // Quantization can successfully map an edit back to the same effective
    // volume. No new snapshot is then emitted, so repair the initiating
    // input even on a successful no-op. Rejected actions use onError().
    if(!disposed){const actual=player.state.volume;syncVolume(actual,0,1);fillRange(volume,actual);}
  }),eventOptions);
  mute.addEventListener('click',()=>run(()=>player.setMuted(!player.state.muted)),eventOptions);
  shuffle.addEventListener('click',()=>run(()=>player.setShuffle(!player.state.shuffle)),eventOptions);
  repeat.addEventListener('click',()=>run(()=>player.setRepeat(player.state.repeat==='off'?'all':player.state.repeat==='all'?'one':'off')),eventOptions);
  artwork.addEventListener('error',()=>{if(artwork.complete&&artwork.naturalWidth===0)artwork.hidden=true;},eventOptions);
  list.addEventListener('click',event=>{
    const target=event.target;
    if (!target || !('closest' in target) || typeof target.closest!=='function') return;
    const row=target.closest('button[data-track-id]');
    if (!row || !list.contains(row)) return;
    const id=/** @type {HTMLButtonElement} */ (row).dataset.trackId;
    if (id!==undefined) run(()=>player.state.currentTrack?.id===id&&(player.state.status==='playing'||player.state.playPending)?player.pause():player.play(id),true);
  },eventOptions);
  /** @type {()=>void} */ let unsubscribe=()=>{};
  function disposeView() {
    if(disposed)return;
    disposed=true;clearAction();abort.abort();unsubscribe();rate.destroy();
    const old=detachGesture();if(old)void old.session.cancel().catch(()=>{});
    artwork.removeAttribute('src');rows.clear();root.remove();previousState=null;bufferPresentation=null;
  }
  try { unsubscribe=player.subscribe(update);update(player.state);holder.append(root); }
  catch(error) { disposeView();throw error; }
  return viewHandle({target:root,dispose:disposeView});
}
