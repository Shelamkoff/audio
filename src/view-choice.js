/** @typedef {Readonly<{value:string,label:string}>} Choice */
let nextId=0;
/** @type {string|null} */
let namespace=null;

/** @param {Document} doc */
function choiceNamespace(doc) {
  // Module copies can share a document or a closed shadow tree, including
  // while detached. A counter alone cannot distinguish their ID references.
  // getRandomValues is also available in non-secure browser contexts.
  if(namespace===null){
    const words=(doc.defaultView?.crypto??globalThis.crypto).getRandomValues(new Uint32Array(4));
    namespace=Array.from(words,word=>word.toString(16).padStart(8,'0')).join('');
  }
  return namespace;
}

/**
 * Internal, controlled select-only combobox. The active option is separate
 * from the committed value. A manual top-layer popover avoids clipping and
 * does not dismiss unrelated host popovers. Older engines use an inline panel.
 * @param {Document} doc
 * @param {string} label
 * @param {(value:string)=>void} onSelect
 */
export function createChoice(doc,label,onSelect) {
  const element=doc.createElement('div');element.className='audio-choice';
  const trigger=doc.createElement('button');trigger.type='button';trigger.className='audio-choice__trigger';
  trigger.setAttribute('role','combobox');trigger.setAttribute('aria-label',label);
  trigger.setAttribute('aria-haspopup','listbox');trigger.setAttribute('aria-expanded','false');
  const display=doc.createElement('span');display.className='audio-choice__value';
  const arrow=doc.createElement('span');arrow.className='audio-choice__arrow';arrow.setAttribute('aria-hidden','true');trigger.append(display,arrow);
  const panel=doc.createElement('div');panel.className='audio-choice__panel';panel.setAttribute('role','listbox');panel.setAttribute('aria-label',label);
  do {panel.id='audio-choice-'+choiceNamespace(doc)+'-'+(++nextId);} while(doc.getElementById(panel.id));
  trigger.setAttribute('aria-controls',panel.id);
  const topLayer=typeof panel.showPopover==='function' && typeof panel.hidePopover==='function';
  if(topLayer)panel.setAttribute('popover','manual');else panel.hidden=true;
  element.append(trigger,panel);
  const win=doc.defaultView;
  const Abort=win?.AbortController??AbortController;
  const lifetime=new Abort();const events={signal:lifetime.signal};
  /** @type {AbortController|null} */ let openEvents=null;
  /** @type {ResizeObserver|null} */ let observer=null;
  /** @type {IntersectionObserver|null} */ let visibilityObserver=null;
  /** @type {readonly Choice[]} */ let choices=[];
  /** @type {HTMLElement[]} */ let nodes=[];
  /** @type {DOMRect|null} */ let anchorRect=null;
  /** @type {number|null} */ let positionFrame=null;
  let value='',active=-1,opened=false,disposed=false;
  let opening=false,openingCancelled=false,closing=false;
  let revision=0;
  let search='',searchedAt=0;
  let placedHeight=0;

  function panelZoom() {
    const zoom=panel.currentCSSZoom;
    if(Number.isFinite(zoom)&&zoom>0)return zoom;
    // Older engines may support CSS zoom without exposing currentCSSZoom.
    // Compare the visual border box with the unzoomed CSS border box.
    // A host can override box-sizing, and older engines use content-box.
    const style=win?.getComputedStyle(panel);
    let width=style?parseFloat(style.width):0;
    if(style&&style.boxSizing==='content-box') {
      width+=parseFloat(style.paddingLeft)+parseFloat(style.paddingRight)+
        parseFloat(style.borderLeftWidth)+parseFloat(style.borderRightWidth);
    }
    const ratio=width>0?panel.getBoundingClientRect().width/width:1;
    return Number.isFinite(ratio)&&ratio>0?ratio:1;
  }
  function place() {
    if(!opened||!win)return;
    if(!trigger.isConnected){close();return;}
    const rect=trigger.getBoundingClientRect();
    if(rect.width<=0||rect.height<=0){close();return;}
    anchorRect=rect;
    const viewport=win.visualViewport;
    const left=viewport?.offsetLeft??0,top=viewport?.offsetTop??0;
    const right=left+(viewport?.width??doc.documentElement.clientWidth);
    const bottom=top+(viewport?.height??doc.documentElement.clientHeight);
    if(rect.bottom<=top||rect.top>=bottom||rect.right<=left||rect.left>=right){close();return;}
    // With only final height constraints applied, the browser preserves or
    // clamps manual scroll naturally. Reveal a previously visible active
    // option after a shrink, without undoing deliberate manual scrolling.
    const previousHeight=Math.max(placedHeight,panel.clientHeight);
    const activeNode=nodes[active];
    const keepActiveVisible=activeNode!==undefined&&previousHeight>0&&
      activeNode.offsetTop>=panel.scrollTop-1&&activeNode.offsetTop+activeNode.offsetHeight<=panel.scrollTop+previousHeight+1;
    if(topLayer) {
      const margin=6,gap=4;
      // Fixed top-layer coordinates and CSS lengths are in the panel's
      // unzoomed space, while anchor/viewport rectangles are visual pixels.
      const zoom=panelZoom();
      panel.style.setProperty('--_audio-select-available-width',Math.max(0,right-left-margin*2)/zoom+'px');
      panel.style.setProperty('--_audio-select-trigger-width',rect.width/zoom+'px');
      // Measuring against the larger available side is sufficient to choose
      // placement. Do not temporarily expand to the full viewport: that
      // forces layout and can clamp the user's scroll position on every move.
      const below=Math.max(0,bottom-margin-rect.bottom-gap),above=Math.max(0,rect.top-gap-top-margin);
      panel.style.setProperty('--_audio-select-available-height',Math.max(above,below)/zoom+'px');
      const panelRect=panel.getBoundingClientRect();
      const {width,height}=panelRect;
      const upward=height>below&&above>below;
      const rtl=win.getComputedStyle(trigger).direction==='rtl';
      const x=rtl?rect.left:rect.right-width;
      panel.style.left=Math.max(left+margin,Math.min(x,right-margin-width))/zoom+'px';
      panel.style.top=Math.max(top+margin,upward?rect.top-gap-height:rect.bottom+gap)/zoom+'px';
    }
    placedHeight=panel.clientHeight;
    if(keepActiveVisible&&activeNode)reveal(activeNode);
  }
  // ResizeObserver does not report position-only layout shifts. Track the
  // anchor only while the top-layer popup is open; unchanged frames do not
  // write styles. Never keep a frame callback after close or destruction.
  function monitorPosition() {
    positionFrame=null;
    if(!opened||!topLayer||!win)return;
    if(!trigger.isConnected||!panel.matches(':popover-open')){close();return;}
    const rect=trigger.getBoundingClientRect();
    if(!anchorRect||rect.x!==anchorRect.x||rect.y!==anchorRect.y||rect.width!==anchorRect.width||rect.height!==anchorRect.height)place();
    if(opened)positionFrame=win.requestAnimationFrame(monitorPosition);
  }
  /** @param {HTMLElement} node */
  function reveal(node) {
    // Options are direct children of the positioned panel. Use its local
    // layout coordinates rather than visual rectangles, which include CSS
    // zoom and ancestor transforms but are incompatible with scrollTop.
    const top=node.offsetTop,bottom=top+node.offsetHeight;
    const scrollTop=panel.scrollTop,height=panel.clientHeight;
    if(top<scrollTop||node.offsetHeight>height)panel.scrollTop=top;
    else if(bottom>scrollTop+height)panel.scrollTop=bottom-height;
  }
  /** @param {number} index @param {boolean} [scroll] */
  function highlight(index,scroll=true) {
    active=Math.max(0,Math.min(index,choices.length-1));
    const node=nodes[active];
    if(!opened||!node)return;
    trigger.setAttribute('aria-activedescendant',node.id);
    for(let i=0;i<nodes.length;i++)nodes[i]?.toggleAttribute('data-active',i===active);
    if(scroll)reveal(node);
  }
  function hidePanel() {
    if(topLayer){if(panel.matches(':popover-open'))panel.hidePopover();}else panel.hidden=true;
  }
  function close() {
    if(opening)openingCancelled=true;
    if(!opened)return;
    opened=false;openEvents?.abort();openEvents=null;observer?.disconnect();observer=null;
    visibilityObserver?.disconnect();visibilityObserver=null;
    if(positionFrame!==null)win?.cancelAnimationFrame(positionFrame);
    positionFrame=null;anchorRect=null;placedHeight=0;
    trigger.setAttribute('aria-expanded','false');trigger.removeAttribute('aria-activedescendant');
    for(const node of nodes)node.removeAttribute('data-active');
    search='';searchedAt=0;
    closing=true;
    try{hidePanel();}finally{closing=false;}
  }
  function canOpen() {
    return !disposed&&!trigger.disabled&&choices.length>0&&trigger.isConnected&&panel.isConnected;
  }
  /** @param {number} [index] */
  function open(index) {
    if(opened||opening||closing||!canOpen())return;
    const startingRevision=revision;
    opening=true;openingCancelled=false;
    try {
      trigger.focus({preventScroll:true});
      // Host focus and beforetoggle listeners may close, remove, disable or
      // destroy the owner synchronously. A canceled native open must never
      // publish an expanded ARIA state or install open-lifetime listeners.
      if(openingCancelled||!canOpen()||!trigger.matches(':focus'))return;
      try{if(topLayer)panel.showPopover();else panel.hidden=false;}
      catch(error){
        if(error instanceof (win?.DOMException??DOMException)&&error.name==='InvalidStateError')return;
        throw error;
      }
      if(openingCancelled||!canOpen()||!trigger.matches(':focus')||(topLayer&&!panel.matches(':popover-open')))return;
      opened=true;trigger.setAttribute('aria-expanded','true');
    } finally {
      if(!opened){closing=true;try{hidePanel();}finally{closing=false;}}
      opening=false;openingCancelled=false;
    }
    openEvents=new Abort();const options={signal:openEvents.signal};
    // Each shadow boundary can hide inner nodes from an outer composedPath.
    // Observe at each boundary, treating its child host as potentially inside.
    // The innermost listener then distinguishes the actual selection subtree.
    let boundary=element.getRootNode();
    /** @type {Node} */ let inside=element;
    for(;;){
      const target=inside;
      /** @param {Event} event */
      const dismiss=event=>{if(!event.composedPath().includes(target))close();};
      boundary.addEventListener('pointerdown',dismiss,{...options,capture:true});
      boundary.addEventListener('focusin',dismiss,{...options,capture:true});
      boundary.addEventListener('scroll',event=>{if(event.target!==panel)place();},{...options,capture:true,passive:true});
      if(!('host' in boundary))break;
      inside=/** @type {ShadowRoot} */ (boundary).host;
      boundary=inside.getRootNode();
    }
    win?.addEventListener('blur',close,options);
    win?.addEventListener('resize',place,options);
    win?.visualViewport?.addEventListener('resize',place,options);
    win?.visualViewport?.addEventListener('scroll',place,options);
    if(win?.ResizeObserver){observer=new win.ResizeObserver(place);observer.observe(trigger);observer.observe(panel);}
    // A top-layer panel may escape clipping, but its trigger must remain
    // visible through every ancestor scroller. Observe both native and inline
    // presentations; ignore callbacks queued by a previous open lifetime.
    if(win?.IntersectionObserver){
      const current=new win.IntersectionObserver(entries=>{
        if(!opened||visibilityObserver!==current)return;
        const entry=entries[entries.length-1];
        if(entry&&(!entry.isIntersecting||entry.intersectionRect.width<=0||entry.intersectionRect.height<=0))close();
      },{threshold:[0,Number.EPSILON]});
      visibilityObserver=current;current.observe(trigger);
    }
    const selectedIndex=choices.findIndex(choice=>choice.value===value);
    // Host updates during focus/beforetoggle take precedence over a stale
    // requested index, including when the same choices acquire a new value.
    place();highlight(startingRevision===revision&&index!==undefined?index:Math.max(0,selectedIndex));
    if(opened&&topLayer&&win)positionFrame=win.requestAnimationFrame(monitorPosition);
  }
  /** @param {number} index */
  function commit(index) {
    if(!opened||(topLayer?!panel.matches(':popover-open'):panel.hidden)){close();return;}
    const choice=choices[index],startingRevision=revision;close();
    // Closing a native popover synchronously dispatches beforetoggle. A host
    // update during that event supersedes a tentative selection.
    if(choice&&startingRevision===revision&&choice.value!==value&&!disposed&&!trigger.disabled)onSelect(choice.value);
  }
  // Some platforms (notably macOS WebKit) do not focus buttons on
  // mouse activation. Pressing the already focused trigger can blur it
  // before click, closing the popup and letting click reopen it.
  // Keep focus until the existing click handler performs the toggle.
  trigger.addEventListener('mousedown',event=>{if(opened&&event.button===0)event.preventDefault();},events);
  trigger.addEventListener('click',()=>{
    // A native dismissal takes effect before its queued toggle notification.
    // End the old lifetime before opening the visibly closed choice again.
    if(opened&&topLayer&&!panel.matches(':popover-open'))close();
    if(opened)close();else open();
  },events);
  trigger.addEventListener('blur',close,events);
  trigger.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.isComposing||event.keyCode===229)return;
    const key=event.key;
    // Shift can be required to type an ordinary digit or uppercase letter
    // on some keyboard layouts. Preserve modified navigation/activation
    // shortcuts while admitting the resulting printable typeahead key.
    const typeahead=key.length===1&&key!==' ';
    if(event.ctrlKey||event.metaKey||event.shiftKey&&key!=='Tab'&&!typeahead)return;
    if(key==='Tab'){if(opened)commit(active);return;}
    if(key==='Escape'&&opened){event.preventDefault();event.stopPropagation();close();return;}
    if(key==='Enter'||key===' '){event.preventDefault();if(!event.repeat){if(opened)commit(active);else open();}return;}
    if(event.altKey){
      if(key==='ArrowDown'){event.preventDefault();open();}
      if(key==='ArrowUp'&&opened){event.preventDefault();commit(active);}
      return;
    }
    if(['ArrowDown','ArrowUp','Home','End','PageUp','PageDown'].includes(key)){
      event.preventDefault();
      if(!opened){open(key==='Home'||key==='ArrowUp'?0:key==='End'?choices.length-1:undefined);return;}
      const target=key==='Home'?0:key==='End'?choices.length-1:active+({ArrowDown:1,ArrowUp:-1,PageUp:-10,PageDown:10}[key]??0);
      highlight(target);return;
    }
    if(key.length===1){
      event.preventDefault();
      const startingRevision=revision;
      if(!opened)open();
      // A canceled opening has no search session. A synchronous host update
      // during focus or beforetoggle owns the new selection.
      if(!opened||startingRevision!==revision)return;
      const now=Date.now(),letter=key.toLocaleLowerCase();
      search=now-searchedAt>600?letter:search+letter;searchedAt=now;
      const cycle=search.length>1&&[...search].every(c=>c===letter);
      const query=cycle?letter:search;
      for(let offset=0;offset<choices.length;offset++){
        const index=(Math.max(0,active)+(cycle?1:0)+offset)%choices.length;
        if(choices[index]?.label.toLocaleLowerCase().startsWith(query)){highlight(index);break;}
      }
    }
  },events);
  // Options are not separate tab stops; keep focus on the combobox, while
  // allowing native touch scrolling in the popup.
  panel.addEventListener('mousedown',event=>event.preventDefault(),events);
  panel.addEventListener('click',event=>{
    const index=nodes.findIndex(node=>event.composedPath().includes(node));
    if(opened&&index>=0)commit(index);
  },events);
  panel.addEventListener('toggle',()=>{if(opened&&topLayer&&!panel.matches(':popover-open'))close();},events);
  /** @param {readonly Choice[]} options @param {string} selected @param {boolean} [disabled] */
  function update(options,selected,disabled=false) {
    if(disposed)return;
    const oldActive=choices[active]?.value;
    const changed=choices.length!==options.length||options.some((choice,i)=>choice.value!==choices[i]?.value||choice.label!==choices[i]?.label);
    const selection=options.find(choice=>choice.value===selected);
    if(!selection)throw new TypeError('Selected choice is missing');
    const valueChanged=value!==selected;
    if(changed||valueChanged||trigger.disabled!==disabled)revision++;
    const updatingRevision=revision;
    value=selected;trigger.disabled=disabled;
    // Native disabling can synchronously blur the focused trigger and close
    // its popover. A newer controlled update in those callbacks owns the UI.
    if(disposed||revision!==updatingRevision)return;
    if(display.textContent!==selection.label)display.textContent=selection.label;
    if(changed){
      choices=options.map(choice=>({...choice}));
      nodes=choices.map((choice,index)=>{
        const node=doc.createElement('div');node.className='audio-choice__option';node.id=panel.id+'-'+index;node.setAttribute('role','option');
        const text=doc.createElement('span');text.textContent=choice.label;
        const check=doc.createElement('span');check.className='audio-choice__check';check.setAttribute('aria-hidden','true');
        node.append(text,check);return node;
      });
      panel.replaceChildren(...nodes);
    }
    if(changed||valueChanged)for(let i=0;i<choices.length;i++)nodes[i]?.setAttribute('aria-selected',String(choices[i]?.value===value));
    if(disabled){close();return;}
    if(opened&&(changed||valueChanged)){
      const index=choices.findIndex(choice=>choice.value===(valueChanged?selected:oldActive));
      place();
      if(!disposed&&opened&&revision===updatingRevision)highlight(index<0?choices.findIndex(choice=>choice.value===value):index);
    }
  }
  return {element,trigger,update,close,destroy(){if(disposed)return;disposed=true;close();lifetime.abort();element.remove();nodes=[];choices=[];}};
}
