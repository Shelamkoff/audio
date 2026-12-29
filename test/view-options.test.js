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
    this.classList={add(){}};this.hidden=false;this.disabled=false;this.textContent='';this.value='0';this.parent=null;
  }
  append(...nodes){for(const node of nodes){node.parent=this;this.children.push(node);}}
  setAttribute(key,value){this.attributes.set(key,String(value));}
  getAttribute(key){return this.attributes.get(key)??null;}
  removeAttribute(key){this.attributes.delete(key);}
  replaceChildren(...nodes){this.children=[];this.append(...nodes);}
  get valueAsNumber(){return Number(this.value);}
  get childElementCount(){return this.children.length;}
  remove(){if(this.parent)this.parent.children=this.parent.children.filter(node=>node!==this);}
}
const doc={createElement(tag){return new Element(this,tag);},createElementNS(namespace,tag){return new Element(this,tag);},getElementById(){return null;}};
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
