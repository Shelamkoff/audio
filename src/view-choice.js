/** @typedef {Readonly<{value:string,label:string}>} Choice */
let nextId=0;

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
  do {panel.id='audio-choice-'+(++nextId);} while(doc.getElementById(panel.id));
  trigger.setAttribute('aria-controls',panel.id);
  const topLayer=typeof panel.showPopover==='function' && typeof panel.hidePopover==='function';
  if(topLayer)panel.setAttribute('popover','manual');else panel.hidden=true;
  element.append(trigger,panel);
  const win=doc.defaultView;
  const Abort=win?.AbortController??AbortController;
  const lifetime=new Abort();const events={signal:lifetime.signal};
  /** @type {AbortController|null} */ let openEvents=null;
  /** @type {ResizeObserver|null} */ let observer=null;
  /** @type {readonly Choice[]} */ let choices=[];
  /** @type {HTMLElement[]} */ let nodes=[];
  let value='',active=-1,opened=false,disposed=false;
  let search='',searchedAt=0;

  function place() {
    if(!opened||!topLayer||!win)return;
    if(!trigger.isConnected){close();return;}
    const rect=trigger.getBoundingClientRect();
    const viewport=win.visualViewport;
    const left=viewport?.offsetLeft??0,top=viewport?.offsetTop??0;
    const right=left+(viewport?.width??doc.documentElement.clientWidth);
    const bottom=top+(viewport?.height??doc.documentElement.clientHeight);
    if(rect.bottom<=top||rect.top>=bottom||rect.right<=left||rect.left>=right){close();return;}
    const margin=6,gap=4;
    panel.style.setProperty('--_audio-select-available-width',Math.max(0,right-left-margin*2)+'px');
    panel.style.setProperty('--_audio-select-trigger-width',rect.width+'px');
    // Apply the host's maximum height before choosing the side of the trigger.
    panel.style.setProperty('--_audio-select-available-height',Math.max(0,bottom-top-margin*2)+'px');
    const wanted=panel.getBoundingClientRect().height;
    const below=Math.max(0,bottom-margin-rect.bottom-gap),above=Math.max(0,rect.top-gap-top-margin);
    const upward=below<wanted&&above>below;
    panel.style.setProperty('--_audio-select-available-height',Math.min(upward?above:below,Math.max(0,bottom-top-margin*2))+'px');
    const width=panel.getBoundingClientRect().width,height=panel.getBoundingClientRect().height;
    const rtl=win.getComputedStyle(trigger).direction==='rtl';
    const x=rtl?rect.left:rect.right-width;
    panel.style.left=Math.max(left+margin,Math.min(x,right-margin-width))+'px';
    panel.style.top=Math.max(top+margin,upward?rect.top-gap-height:rect.bottom+gap)+'px';
  }
  /** @param {number} index @param {boolean} [scroll] */
  function highlight(index,scroll=true) {
    active=Math.max(0,Math.min(index,choices.length-1));
    const node=nodes[active];
    if(!opened||!node)return;
    trigger.setAttribute('aria-activedescendant',node.id);
    for(let i=0;i<nodes.length;i++)nodes[i]?.toggleAttribute('data-active',i===active);
    if(scroll){
      const nr=node.getBoundingClientRect(),pr=panel.getBoundingClientRect();
      if(nr.top<pr.top)panel.scrollTop-=pr.top-nr.top;
      else if(nr.bottom>pr.bottom)panel.scrollTop+=nr.bottom-pr.bottom;
    }
  }
  function close() {
    if(!opened)return;
    opened=false;openEvents?.abort();openEvents=null;observer?.disconnect();observer=null;
    trigger.setAttribute('aria-expanded','false');trigger.removeAttribute('aria-activedescendant');
    for(const node of nodes)node.removeAttribute('data-active');
    search='';searchedAt=0;
    if(topLayer){if(panel.matches(':popover-open'))panel.hidePopover();}else panel.hidden=true;
  }
  /** @param {number} [index] */
  function open(index=choices.findIndex(choice=>choice.value===value)) {
    if(disposed||trigger.disabled||opened||!choices.length||!trigger.isConnected)return;
    trigger.focus({preventScroll:true});
    if(topLayer)panel.showPopover();else panel.hidden=false;
    opened=true;trigger.setAttribute('aria-expanded','true');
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
    if(topLayer&&win?.ResizeObserver){observer=new win.ResizeObserver(place);observer.observe(trigger);observer.observe(panel);}
    place();highlight(Math.max(0,index));
  }
  /** @param {number} index */
  function commit(index) {
    const choice=choices[index];close();
    if(choice&&choice.value!==value&&!disposed&&!trigger.disabled)onSelect(choice.value);
  }
  trigger.addEventListener('click',()=>{if(opened)close();else open();},events);
  trigger.addEventListener('blur',close,events);
  trigger.addEventListener('keydown',event=>{
    const key=event.key;
    if(event.ctrlKey||event.metaKey||event.shiftKey&&key!=='Tab')return;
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
      event.preventDefault();if(!opened)open();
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
    const valueChanged=value!==selected;value=selected;trigger.disabled=disabled;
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
      place();highlight(index<0?choices.findIndex(choice=>choice.value===value):index);
    }
  }
  return {element,trigger,update,close,destroy(){if(disposed)return;close();disposed=true;lifetime.abort();element.remove();nodes=[];choices=[];}};
}
