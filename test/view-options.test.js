import test from 'node:test';
import assert from 'node:assert/strict';
import { mountAudioPlayer } from '../src/view.js';
import { AudioPlayer } from '../src/player.js';

// Small DOM seam for option/label semantics; browser focus, styles and
// native controls are exercised separately in the integration fixture.
class Element extends EventTarget {
  constructor(doc,tag) {
    super();this.ownerDocument=doc;this.tagName=tag;this.nodeType=1;this.children=[];
    this.attributes=new Map();this.dataset={};
    this.style={setProperty(key,value){this[key]=value;},getPropertyValue(key){return this[key]??'';}};
    this.classList={add(){}};this.hidden=false;this.disabled=false;this.textContent='';this.value='0';this.parent=null;this.isConnected=true;
  }
  append(...nodes){for(const node of nodes){node.parent=this;this.children.push(node);}}
  setAttribute(key,value){this.attributes.set(key,String(value));}
  getAttribute(key){return this.attributes.get(key)??null;}
  removeAttribute(key){this.attributes.delete(key);}
  toggleAttribute(key,value){if(value)this.setAttribute(key,'');else this.removeAttribute(key);}
  focus(){this.ownerDocument.activeElement=this;}
  matches(selector){return selector===':focus'&&this.ownerDocument.activeElement===this;}
  getRootNode(){return this.ownerDocument;}
  replaceChildren(...nodes){this.children=[];this.append(...nodes);}
  get valueAsNumber(){return Number(this.value);}
  get childElementCount(){return this.children.length;}
  remove(){if(this.parent)this.parent.children=this.parent.children.filter(node=>node!==this);}
}
const doc=Object.assign(new EventTarget(),{createElement(tag){return new Element(this,tag);},createElementNS(namespace,tag){return new Element(this,tag);},getElementById(){return null;}});
class Media extends EventTarget {
  currentTime=0;duration=NaN;readyState=0;paused=true;ended=false;seeking=false;
  seekable={length:0};buffered={length:0};volume=1;muted=false;playbackRate=1;defaultPlaybackRate=1;error=null;
  pause(){} load(){} removeAttribute(){}
}
const descendants=node=>[node,...node.children.flatMap(descendants)];

test('inherited view labels are read once and localize the mounted control like own labels',()=>{
  let reads=0;
  let unrelatedReads=0;
  class Labels {
    get play(){reads++;return 'Lecture';}
    get unrelated(){unrelatedReads++;return 'ignored';}
  }
  const player=new AudioPlayer(new Media(),()=> 'https://example.test/');
  try{
    for(const labels of [{play:'Lecture'},Object.create({play:'Lecture'}),new Labels()]){
      const holder=doc.createElement('div');
      const view=mountAudioPlayer(holder,player,{layout:'standard',labels});
      try{
        const control=descendants(holder).find(node=>node.className?.includes('button--primary'));
        assert.equal(control.getAttribute('aria-label'),'Lecture');
        const volume=descendants(holder).find(node=>node.className==='audio-player__volume');
        assert.equal(volume.getAttribute('aria-label'),'Volume','unspecified labels retain their defaults');
      }finally{view.destroy();}
    }
    assert.equal(reads,1);
    assert.equal(unrelatedReads,0);
    const holder=doc.createElement('div');
    assert.throws(()=>mountAudioPlayer(holder,player,{labels:Object.create({play:42})}),/Invalid label: play/);
    assert.equal(holder.childElementCount,0);
  }finally{player.destroy();}
});

test('speed selector accepts printable shift-modified typeahead without selecting until commit',()=>{
  const player=new AudioPlayer(new Media(),()=> 'https://example.test/');
  try{
    for(const shiftKey of [false,true]){
      player.setPlaybackRate(.5);
      const holder=doc.createElement('div'),view=mountAudioPlayer(holder,player,{layout:'standard'});
      try {
        const trigger=descendants(holder).find(node=>node.getAttribute('role')==='combobox');
        const key=(value,modifiers={})=>trigger.dispatchEvent(Object.assign(new Event('keydown',{cancelable:true}),{key:value,...modifiers}));
        assert.equal(key('ArrowDown',{shiftKey:true}),true,'Shift-navigation remains available to the host');
        assert.equal(key(' ',{shiftKey:true}),true,'Shift+Space keeps its prior host behavior');
        assert.equal(key('Enter',{shiftKey:true}),true,'Shift+Enter keeps its prior host behavior');
        assert.equal(key('1',{ctrlKey:true}),true,'Ctrl shortcuts are not typeahead');
        assert.equal(key('1',{shiftKey}),false,'the printable key must be consumed');
        assert.equal(trigger.getAttribute('aria-expanded'),'true');
        assert.equal(player.state.playbackRate,.5,'typeahead is only a preview');
        const active=descendants(holder).find(node=>node.id===trigger.getAttribute('aria-activedescendant'));
        assert.equal(active.children[0].textContent,'1×');
        key('Enter');
        assert.equal(player.state.playbackRate,1);
        assert.equal(trigger.getAttribute('aria-expanded'),'false');
      }finally{view.destroy();}
    }
  }finally{player.destroy();}
});

test('undefined optional label values retain defaults without weakening validation',()=>{
  let reads=0;
  let unrelatedReads=0;
  class Labels {
    get play(){reads++;return undefined;}
    get volume(){return 'Lautstärke';}
    get unrelated(){unrelatedReads++;return 'ignored';}
  }
  const player=new AudioPlayer(new Media(),()=> 'https://example.test/');
  try {
    const variants=[
      {play:undefined,volume:'Lautstärke'},
      Object.create({play:undefined,volume:'Lautstärke'}),
      new Labels()
    ];
    for(const labels of variants){
      const holder=doc.createElement('div');
      const view=mountAudioPlayer(holder,player,{layout:'standard',labels});
      try{
        const play=descendants(holder).find(node=>node.className?.includes('button--primary'));
        const volume=descendants(holder).find(node=>node.className==='audio-player__volume');
        assert.equal(play.getAttribute('aria-label'),'Play');
        assert.equal(volume.getAttribute('aria-label'),'Lautstärke');
      } finally {view.destroy();}
    }
    assert.equal(reads,1);
    assert.equal(unrelatedReads,0);
    for(const play of [null,42,'','   ']){
      const holder=doc.createElement('div');
      assert.throws(()=>mountAudioPlayer(holder,player,{labels:{play}}),/Invalid label: play/);
      assert.equal(holder.childElementCount,0);
    }
  } finally {player.destroy();}
});
