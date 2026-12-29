"""Real DOM/media lifecycle regressions, including closed shadow roots."""
import base64
import io
from pathlib import Path
import wave
from playwright.sync_api import sync_playwright
from launch import launch_browser

root = Path(__file__).resolve().parents[2]
files = {name: (root / 'src' / name).read_text() for name in (
    'waveform.js', 'playlist.js', 'playback-order.js', 'player.js', 'waveform-loader.js',
    'index.js', 'view-graphics.js', 'view-choice.js', 'view.js'
)}
fixture = io.BytesIO()
with wave.open(fixture, 'wb') as audio:
    audio.setnchannels(1); audio.setsampwidth(2); audio.setframerate(8000)
    audio.writeframes(bytes(8000 * 2 * 30))

with sync_playwright() as playwright:
    browser = launch_browser(playwright)
    page = browser.new_page(viewport={'width': 800, 'height': 850})
    page.set_default_timeout(5000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.set_content('<button id="outside">Outside</button><main id="host"></main>')
    page.evaluate(r'''async ({files, wav})=>{
      const urls={};
      for(const [name,source] of Object.entries(files)){
        const linked=source.replace(/(from ['"])\.\/(.*?)['"]/g,(_,prefix,dependency)=>prefix+urls[dependency]+"'");
        urls[name]=URL.createObjectURL(new Blob([linked],{type:'text/javascript'}));
      }
      const {Playlist,createAudioPlayer}=await import(urls['index.js']);
      const {mountAudioPlayer}=await import(urls['view.js']);
      for(const url of Object.values(urls))URL.revokeObjectURL(url);
      window.src=URL.createObjectURL(new Blob([Uint8Array.from(atob(wav),c=>c.charCodeAt(0))],{type:'audio/wav'}));
      window.reset=(shadow,nested)=>{
        window.view?.destroy();window.player?.destroy();
        document.querySelector('#host').replaceChildren();
        const wrapper=document.createElement('div');document.querySelector('#host').append(wrapper);
        let mountRoot=wrapper;window.scope=document;window.focusTarget=null;
        if(nested){
          const outer=wrapper.attachShadow({mode:nested.outerMode});
          let parent=outer;
          if(nested.deep){
            const middleHost=document.createElement('div');outer.append(middleHost);
            parent=middleHost.attachShadow({mode:nested.innerMode});
          }
          const innerHost=document.createElement('div');parent.append(innerHost);
          mountRoot=innerHost.attachShadow({mode:nested.innerMode});window.scope=mountRoot;
          const control=document.createElement('button');control.textContent='Other control';
          if(nested.location==='sibling'){
            const siblingHost=document.createElement('div');outer.append(siblingHost);
            siblingHost.attachShadow({mode:nested.innerMode}).append(control);
          }else if(nested.location==='outer')outer.append(control);
          else if(nested.location==='inner')mountRoot.append(control);
          if(nested.location==='host'){
            innerHost.tabIndex=0;window.focusTarget=innerHost;
          }else window.focusTarget=nested.location==='document'?document.querySelector('#outside'):control;
        }else if(shadow){
          mountRoot=wrapper.attachShadow({mode:'closed'});window.scope=mountRoot;
        }
        const holder=document.createElement('div');mountRoot.append(holder);
        window.player=createAudioPlayer({playlist:new Playlist(['a','b','c'].map(id=>({id,src,title:id,waveform:[.2,.7]})))});
        const style=document.createElement('style');style.textContent=`
          .audio-player svg{width:20px;height:20px}
          .audio-player__waveform{height:20px}
          .audio-player__seek-area{position:relative;width:240px;height:44px}
          .audio-player__seek{width:240px;height:44px;position:absolute;inset:0}
          .audio-player__progress-rail{width:220px;height:6px}
          .audio-player__track{display:flex;align-items:center;min-height:32px}
          .audio-player [hidden]{display:none!important}
        `;holder.append(style);
        window.mountView=mountAudioPlayer;window.holder=holder;
        window.view=mountAudioPlayer(holder,player);
        window.root=holder.querySelector('.audio-player');
        window.seek=root.querySelector('.audio-player__seek');
        window.row=id=>root.querySelector('[data-track-id="'+id+'"]');
        window.outside=document.querySelector('#outside');
      };
    }''', {'files': files, 'wav': base64.b64encode(fixture.getvalue()).decode()})

    def reset(shadow=False):
        page.evaluate('reset', shadow)
        page.wait_for_function("player.state.status==='ready' && !seek.disabled")

    # Focus is relative to the owning tree, not necessarily document.
    reset(True)
    page.evaluate("window.focused=row('b');focused.focus();player.setPlaylist(player.state.playlist.withMovedTrack('b',0))")
    assert page.evaluate("row('b')===focused && scope.activeElement===focused"), 'shadow focus lost on reorder'
    page.evaluate("player.setPlaylist(player.state.playlist.withoutTrack('b'))")
    assert page.evaluate("scope.activeElement===row('a')"), 'shadow focus lost on removal'
    page.evaluate("player.setPlaylist(player.state.playlist.withoutTrack('c').withoutTrack('a'))")
    assert page.evaluate("scope.activeElement===root.querySelector('.audio-player__rate')"), 'empty playlist has no focus fallback'

    # Focus inside closed roots also owns ordinary keyboard seeking.
    reset(True)
    page.evaluate('seek.focus()')
    page.keyboard.press('ArrowRight')
    assert page.evaluate('player.state.scrubTime===null && Math.abs(player.state.currentTime-5)<.2')

    # Do not restore a moved row over an explicit focus change by the host.
    # Chromium dispatches blur when moving a focused node; other engines may
    # preserve the focus or not dispatch blur. Assert the contract when fired.
    reset()
    page.evaluate("window.redirected=false;row('b').focus();row('b').addEventListener('blur',()=>{redirected=true;outside.focus();},{once:true});player.setPlaylist(player.state.playlist.withMovedTrack('b',0))")
    assert page.evaluate("!redirected||document.activeElement===outside"), 'focus restoration stole host focus'

    # Intermediate shadow roots matter: two different controls can have
    # the very same document.activeElement because focus is retargeted to
    # their shared outer host. A native blur handler's choice is authoritative.
    def nested_focus(outer_mode, inner_mode, location, action, redirect, deep=False):
        return page.evaluate('''params=>{
          const {outerMode,innerMode,location,action,redirect,deep}=params;
          reset(false,{outerMode,innerMode,location,deep});
          const original=row('b');
          original.focus();
          if(scope.activeElement!==original)throw Error('fixture failed to focus the original row');
          // :focus also matches a shadow host whose descendant is active.
          const targetFocused=()=>location==='host'?
            scope.activeElement===null&&scope.host.getRootNode().activeElement===focusTarget:
            focusTarget.matches(':focus');
          let redirected=0,focusedDuring=false;
          if(redirect)original.addEventListener('blur',()=>{
            redirected++;focusTarget.focus();focusedDuring=targetFocused();
          },{once:true});
          const playlist=player.state.playlist;
          player.setPlaylist(action==='move'?playlist.withMovedTrack('b',0):
            action==='remove'?playlist.withoutTrack('b'):new playlist.constructor());
          const fallback=action==='move'?original:action==='remove'?row('a'):root.querySelector('.audio-player__rate');
          return {redirected,focusedDuring,targetFocused:targetFocused(),
            fallbackFocused:scope.activeElement===fallback};
        }''',{'outerMode':outer_mode,'innerMode':inner_mode,'location':location,'action':action,'redirect':redirect,'deep':deep})

    for outer_mode in ('open','closed'):
        for inner_mode in ('open','closed'):
            for location in ('outer','sibling'):
                for action in ('move','remove'):
                    result=nested_focus(outer_mode,inner_mode,location,action,True)
                    # Chromium fires blur for both DOM operations; platforms
                    # that preserve focus on moving a node may not fire it.
                    if browser.browser_type.name=='chromium':
                        assert result['redirected']==1, result
                    if result['redirected']:
                        assert result['focusedDuring'] and result['targetFocused'], (outer_mode,inner_mode,location,action,result)
                        assert not result['fallbackFocused'], result
                    else:
                        assert result['fallbackFocused'], result

    for location in ('inner','document'):
        for action in ('move','remove'):
            result=nested_focus('closed','closed',location,action,True)
            if result['redirected']:
                assert result['focusedDuring'] and result['targetFocused'] and not result['fallbackFocused'], result
            else:
                assert result['fallbackFocused'], result

    for action in ('move','remove','empty'):
        result=nested_focus('closed','closed','sibling',action,False)
        assert not result['redirected'] and result['fallbackFocused'] and not result['targetFocused'], result
    # The host itself is a legitimate focus destination. Its enclosing
    # activeElement chain may be identical to the focused descendant's chain.
    for action in ('move','remove'):
        result=nested_focus('closed','closed','host',action,True)
        if browser.browser_type.name=='chromium':
            assert result['redirected']==1, result
        if result['redirected']:
            assert result['focusedDuring'] and result['targetFocused'] and not result['fallbackFocused'], result
        else:
            assert result['fallbackFocused'], result
        result=nested_focus('closed','closed','host',action,False)
        assert not result['redirected'] and result['fallbackFocused'] and not result['targetFocused'], result

    # A focus change can occur beyond the immediate enclosing root.
    for action in ('move','remove'):
        result=nested_focus('closed','closed','outer',action,True,True)
        if result['redirected']:
            assert result['focusedDuring'] and result['targetFocused'] and not result['fallbackFocused'], result
        else:
            assert result['fallbackFocused'], result
    # The temporary capture must be gone even when host code destroys the
    # view, a DOM operation throws, or a subscribed edit queues a newer edit.
    for mode in ('normal','destroy','throw','reentry','retired-target','unfocused'):
        result=page.evaluate('''mode=>{
          reset(false,{outerMode:'closed',innerMode:'closed',location:'sibling'});
          const list=root.querySelector('.audio-player__list');
          const original=row('b');
          if(mode!=='unfocused')original.focus();
          const roots=new Set([document,scope,scope.host.getRootNode()]);
          const add=EventTarget.prototype.addEventListener,remove=EventTarget.prototype.removeEventListener;
          const outstanding=new Map();let added=0,removed=0,redirected=false;
          EventTarget.prototype.addEventListener=function(type,listener,options){
            if(type==='focusin'&&options===true&&roots.has(this)){
              added++;if(!outstanding.has(this))outstanding.set(this,new Set());
              outstanding.get(this).add(listener);
            }
            return Reflect.apply(add,this,arguments);
          };
          EventTarget.prototype.removeEventListener=function(type,listener,options){
            if(type==='focusin'&&options===true&&roots.has(this)&&outstanding.get(this)?.delete(listener))removed++;
            return Reflect.apply(remove,this,arguments);
          };
          const insert=list.insertBefore;
          if(mode==='throw')list.insertBefore=()=>{throw Error('controlled DOM edit failure')};
          if(mode==='destroy')original.addEventListener('blur',()=>{redirected=true;view.destroy()},{once:true});
          if(mode==='reentry')original.addEventListener('blur',()=>{
            redirected=true;focusTarget.focus();
            player.setPlaylist(player.state.playlist.withMovedTrack('c',0));
          },{once:true});
          if(mode==='retired-target')original.addEventListener('blur',()=>{redirected=true;row('c').focus()},{once:true});
          try{
            const playlist=player.state.playlist;
            player.setPlaylist(mode==='retired-target'?playlist.withoutTrack('b').withoutTrack('c'):
              playlist.withMovedTrack('b',0));
            return {added,removed,outstanding:[...outstanding.values()].reduce((sum,set)=>sum+set.size,0),
              redirected,rootConnected:root.isConnected,targetFocused:focusTarget.matches(':focus'),
              currentFocused:scope.activeElement===row('a'),originalFocused:scope.activeElement===original,
              order:[...list.querySelectorAll('[data-track-id]')].map(button=>button.dataset.trackId)};
          }finally{
            list.insertBefore=insert;EventTarget.prototype.addEventListener=add;EventTarget.prototype.removeEventListener=remove;
          }
        }''',mode)
        assert result['added']==result['removed'] and result['outstanding']==0, (mode,result)
        if mode=='unfocused':
            assert result['added']==0, result
        else:
            assert result['added']>0, (mode,result)
        if mode=='normal':
            assert result['originalFocused'], result
        if mode=='destroy' and result['redirected']:
            assert not result['rootConnected'], result
        if mode=='throw':
            assert result['order']==['a','b','c'], result
        if mode=='reentry' and result['redirected']:
            assert result['targetFocused'] and result['order']==['c','b','a'], result
        if mode=='retired-target':
            assert result['currentFocused'] and result['order']==['a'], result
    print('PASS: nested shadow playlist focus restoration respects intermediate host redirection and releases temporary capture')

    # When a row lives in an embedded document, its own activeElement may
    # return to body even though the host explicitly focused another document.
    # The native focus chain, not a parent-frame traversal, owns restoration.
    def frame_focus(action, destination, initially_focused=True):
        return page.evaluate('''({action,destination,initiallyFocused})=>{
          reset();
          const frame=document.createElement('iframe'), sibling=document.createElement('iframe');
          document.body.append(frame,sibling);
          const doc=frame.contentDocument,other=sibling.contentDocument;
          const ownerControl=doc.createElement('button'),otherControl=other.createElement('button');
          const frameHolder=doc.createElement('main');
          doc.body.append(ownerControl,frameHolder);other.body.append(otherControl);
          const embedded=mountView(frameHolder,player);
          try{
            const embeddedRoot=frameHolder.querySelector('.audio-player');
            const getRow=id=>embeddedRoot.querySelector('[data-track-id="'+id+'"]');
            const original=getRow('b');original.focus();
            if(doc.activeElement!==original||document.activeElement!==frame||!doc.hasFocus())
              throw Error('fixture failed to focus the embedded row');
            const target=destination==='parent'?outside:destination==='sibling'?otherControl:
              destination==='owner'?ownerControl:destination==='view'?row('a'):null;
            let redirected=0,focusedDuring=false;
            if(!initiallyFocused){
              outside.focus();
              if(doc.hasFocus()||document.activeElement!==outside)throw Error('fixture failed to leave embedded document');
            }else if(target)original.addEventListener('blur',()=>{
              redirected++;target.focus();focusedDuring=target.matches(':focus');
            },{once:true});
            const playlist=player.state.playlist;
            player.setPlaylist(action==='move'?playlist.withMovedTrack('b',0):
              action==='remove'?playlist.withoutTrack('b'):new playlist.constructor());
            const fallback=action==='move'?original:action==='remove'?getRow('a'):
              embeddedRoot.querySelector('.audio-player__rate');
            return {redirected,focusedDuring,targetFocused:target?.matches(':focus')??false,
              outsideFocused:document.activeElement===outside,
              embeddedFocused:document.activeElement===frame&&doc.hasFocus(),
              fallbackFocused:doc.activeElement===fallback&&doc.hasFocus()};
          }finally{embedded.destroy();frame.remove();sibling.remove();}
        }''',{'action':action,'destination':destination,'initiallyFocused':initially_focused})

    for action in ('move','remove','empty'):
        for destination in ('none','parent','sibling','owner','view'):
            # The parent view's row is itself removed when the list is emptied.
            if action=='empty' and destination=='view':
                continue
            result=frame_focus(action,destination)
            if destination=='none':
                assert result['embeddedFocused'] and result['fallbackFocused'], (action,destination,result)
            else:
                if browser.browser_type.name=='chromium':
                    assert result['redirected']==1, (action,destination,result)
                if result['redirected']:
                    assert result['focusedDuring'] and result['targetFocused'] and not result['fallbackFocused'], (action,destination,result)
                    assert result['embeddedFocused']==(destination=='owner'), (action,destination,result)
                else:
                    assert result['embeddedFocused'] and result['fallbackFocused'], (action,destination,result)
        result=frame_focus(action,'none',False)
        assert result['outsideFocused'] and not result['embeddedFocused'] and not result['fallbackFocused'], (action,result)
    print('PASS: playlist focus never restores across an explicit document focus change')

    # beginScrub publishes synchronously. A host may destroy the view or move
    # focus while the session handle is still being returned to its caller.
    for mode in ('destroy', 'blur'):
        reset()
        page.get_by_role('button', name='Play', exact=True).click()
        page.wait_for_function("player.state.status==='playing'&&!player.state.playPending")
        page.evaluate("seek.focus()")
        page.evaluate('''mode=>{
          const off=player.subscribe(state=>{
            if(state.scrubTime===null)return;
            off();if(mode==='destroy')view.destroy();else outside.focus();
          });
        }''', mode)
        page.keyboard.down('ArrowRight');page.keyboard.up('ArrowRight')
        assert page.evaluate('player.state.scrubTime===null'), 'orphaned keyboard scrub: '+mode
        page.wait_for_function("player.state.status==='playing'&&!player.state.playPending")
        if mode=='blur':
            assert page.evaluate('document.activeElement===outside')
            assert not page.locator('.audio-player__seek-area').get_attribute('data-dragging')
        else:
            assert page.locator('.audio-player').count()==0
        page.evaluate('player.pause()')

    # The same race exists on actual pointerdown, before capture is installed.
    for mode in ('destroy','blur'):
        reset()
        page.get_by_role('button',name='Play',exact=True).click()
        page.wait_for_function("player.state.status==='playing'&&!player.state.playPending")
        page.evaluate('''mode=>{
          const off=player.subscribe(state=>{
            if(state.scrubTime===null)return;
            off();if(mode==='destroy')view.destroy();else outside.focus();
          });
        }''',mode)
        box=page.get_by_role('slider',name='Seek').bounding_box()
        page.mouse.move(box['x']+box['width']/2,box['y']+box['height']/2)
        page.mouse.down();page.mouse.up()
        assert page.evaluate('player.state.scrubTime===null'), 'orphaned pointer scrub: '+mode
        page.wait_for_function("player.state.status==='playing'&&!player.state.playPending")
        if mode=='blur':assert page.evaluate('document.activeElement===outside')
        page.evaluate('player.pause()')

    # Pointer hit testing must bypass the native range, while keyboard and
    # assistive input continue to target it. This prevents a second native
    # seek after the managed touch transaction has committed.
    reset()
    assert page.evaluate('''()=>{const r=seek.getBoundingClientRect();const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return getComputedStyle(seek).pointerEvents==='none'&&hit!==seek&&seek.parentElement.contains(hit)}''')
    page.evaluate("seek.focus();seek.value='2';seek.dispatchEvent(new Event('input',{bubbles:true}))")
    assert page.evaluate('document.activeElement===seek && Math.abs(player.state.currentTime-2)<.2')

    # Focus itself can invoke host callbacks before pointerdown starts scrub.
    reset()
    page.evaluate("seek.addEventListener('focus',()=>view.destroy(),{once:true});window.savedSeek=seek")
    page.locator('.audio-player__seek-area').click()
    assert page.evaluate('player.state.scrubTime===null && !savedSeek.isConnected')
    assert page.evaluate("player.state.status==='ready'")

    # A canceled gesture in one view must not leave the surviving view stale.
    reset()
    page.evaluate("""window.secondHolder=document.createElement('div');document.querySelector('#host').append(secondHolder);window.second=mountView(secondHolder,player,{layout:'standard'});seek.focus();window.current=player.state.currentTime""")
    page.keyboard.down('ArrowRight')
    assert page.evaluate('player.state.scrubTime!==null && player.state.currentTime===current')
    assert page.evaluate("Number(secondHolder.querySelector('.audio-player__seek').value)===player.state.scrubTime")
    page.evaluate('view.destroy()')
    page.keyboard.up('ArrowRight')
    assert page.evaluate('player.state.scrubTime===null && player.state.currentTime===current')
    assert page.evaluate("Number(secondHolder.querySelector('.audio-player__seek').value)===current")
    page.evaluate('second.destroy()')
    reset()
    # Within one displayed second, drag updates should change only the two
    # painted position styles, not rewrite static text, controls or SVG nodes.
    records=page.evaluate('''()=>{
      const observer=new MutationObserver(()=>{});observer.observe(root,{attributes:true,childList:true,subtree:true});
      const session=player.beginScrub();session.preview(5);observer.takeRecords();
      for(let i=1;i<=100;i++)session.preview(5+i*.009);
      const records=observer.takeRecords();observer.disconnect();
      const position=Number(seek.value);const percent=parseFloat(root.querySelector('.audio-player__waveform').style.getPropertyValue('--_audio-progress'));
      session.cancel();
      return {total:records.length,static:records.filter(r=>r.attributeName!=='style'||!r.target.matches('.audio-player__waveform,.audio-player__seek-area')).length,position,percent};
    }''')
    assert records['static']==0 and records['total']<=200, records
    assert abs(records['position']-5.9)<.001 and abs(records['percent']-5.9/30*100)<.001, records
    assert page.evaluate('player.state.scrubTime===null')
    # A seek range may also serialize a double to fewer significant digits.
    # Preserve the native readback and resynchronize after an external input.
    rounded_seek=page.evaluate('''()=>{
      const descriptor=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value');
      const session=player.beginScrub();
      let writes=0;
      const target=5.123456789012345;
      try{
        Object.defineProperty(seek,'value',{configurable:true,get(){return descriptor.get.call(this);},
          set(value){writes++;descriptor.set.call(this,Number(value).toPrecision(15));}});
        session.preview(target);
        const represented=seek.valueAsNumber,initialWrites=writes;
        for(let i=0;i<100;i++)player.setMuted(i%2===0);
        const redundant=writes-initialWrites;
        seek.value='7';player.setMuted(true);
        return {initialWrites,redundant,represented,restored:seek.valueAsNumber,preview:player.state.scrubTime};
      }finally{delete seek.value;session.cancel();player.setMuted(false);}
    }''')
    assert rounded_seek['initialWrites']==1 and rounded_seek['redundant']==0, rounded_seek
    assert rounded_seek['preview']==5.123456789012345, rounded_seek
    assert abs(rounded_seek['represented']-rounded_seek['preview'])<=1e-13, rounded_seek
    assert rounded_seek['restored']==rounded_seek['represented'], rounded_seek
    print('PASS: seek range serialization preserves preview without redundant writes')
    # Read counts, not merely mutation counts: immutable snapshots with
    # only a preview position change must not revisit static controls.
    static_reads=page.evaluate('''()=>{
      const buttons=[row('a'),...root.querySelectorAll('.audio-player__settings button')];
      const saved=buttons.map(node=>({node,get:node.getAttribute,has:node.hasAttribute}));
      let reads=0;
      const session=player.beginScrub();session.preview(5);
      try{
        for(const {node,get,has} of saved){
          node.getAttribute=function(name){reads++;return get.call(this,name);};
          node.hasAttribute=function(name){reads++;return has.call(this,name);};
        }
        for(let i=1;i<=100;i++)session.preview(5+i*.009);
        return reads;
      }finally{
        for(const {node,get,has} of saved){node.getAttribute=get;node.hasAttribute=has;}
        session.cancel();
      }
    }''')
    assert static_reads==0, f'unnecessary static-control attribute reads: {static_reads}'
    # Changes must still reach every affected control; settings are not
    # cached forever, and selected-row transport changes remain observable.
    assert page.evaluate('''()=>{
      const shuffle=root.querySelector('button[aria-label="Shuffle"]');
      const repeat=root.querySelector('button[aria-label^="Repeat:"]');
      const mute=root.querySelector('.audio-player__volume-group button');
      player.setShuffle(true);player.setRepeat('all');player.setMuted(true);
      const updated=shuffle.getAttribute('aria-pressed')==='true'&&
        repeat.getAttribute('data-active')==='true'&&repeat.getAttribute('aria-label')==='Repeat: All'&&
        mute.getAttribute('aria-pressed')==='true'&&mute.title==='Unmute';
      player.setShuffle(false);player.setRepeat('off');player.setMuted(false);
      return updated&&shuffle.getAttribute('aria-pressed')==='false'&&
        repeat.getAttribute('data-active')==='false'&&mute.getAttribute('aria-pressed')==='false';
    }'''), 'static controls did not reflect changed state'
    print('PASS: 100 previews perform no static-control attribute reads')
    # Metadata-only edits retain the existing graphic, but changed samples
    # really replace it. A metadata edit must still update its text and row.
    assert page.evaluate('''()=>{
      const bar=root.querySelector('.audio-player__waveform > svg rect'),trackRow=row('a');
      player.setPlaylist(player.state.playlist.withUpdatedTrack({...player.state.currentTrack,title:'Updated'}));
      return bar===root.querySelector('.audio-player__waveform > svg rect')&&row('a')===trackRow&&root.querySelector('.audio-player__title').textContent==='Updated';
    }'''), 'unchanged waveform rebuilt'
    # Canonical arrays now survive ordinary metadata edits. Explicitly supply
    # a fresh equal-value array so the geometry comparison is exercised too.
    assert page.evaluate('''()=>{
      const bar=root.querySelector('.audio-player__waveform > svg rect');
      const waveform=player.state.currentTrack.waveform;
      player.setPlaylist(player.state.playlist.withUpdatedTrack({...player.state.currentTrack,waveform:[...waveform]}));
      return waveform!==player.state.currentTrack.waveform&&bar===root.querySelector('.audio-player__waveform > svg rect');
    }'''), 'fresh equal waveform rebuilt'
    assert page.evaluate('''()=>{
      const bar=root.querySelector('.audio-player__waveform > svg rect');
      player.setPlaylist(player.state.playlist.withUpdatedTrack({...player.state.currentTrack,waveform:[.8,.2]}));
      const next=root.querySelector('.audio-player__waveform > svg rect');
      return bar!==next&&Math.abs(Number(next.getAttribute('height'))-94)<.01;
    }'''), 'changed waveform not rendered'
    # Fault-inject only the duration metadata of the actual owned element.
    # The native seekable ranges and native currentTime writes stay real.
    page.evaluate('''()=>{
      const create=document.createElement;
      document.createElement=function(tag,...args){
        const node=create.call(this,tag,...args);
        if(tag==='audio')window.rangeMedia=node;
        return node;
      };
      try{reset(false);}finally{document.createElement=create;}
    }''')
    page.wait_for_function("player.state.status==='ready' && !seek.disabled && player.state.duration===30 && player.state.seekable.length===1 && player.state.seekable[0].end>=30")
    page.evaluate("Object.defineProperty(rangeMedia,'duration',{configurable:true,get:()=>NaN});rangeMedia.dispatchEvent(new Event('durationchange'))")
    assert page.evaluate("""player.state.duration===null && !player.state.isLive &&
      !seek.disabled && Number(seek.min)===player.state.seekable[0].start &&
      Number(seek.max)===player.state.seekable[0].end &&
      seek.getAttribute('aria-valuetext').endsWith(' / –:––') &&
      root.querySelector('.audio-player__seek-area').dataset.timeline==='progress'""")
    page.evaluate('seek.focus()')
    page.keyboard.press('ArrowRight')
    page.wait_for_function("!player.state.seeking && player.state.scrubTime===null && Math.abs(player.state.currentTime-5)<.2")
    # Infinity is a different state. Do not silently make a live timeline
    # interactive, or render its partial range as a full waveform.
    page.evaluate("Object.defineProperty(rangeMedia,'duration',{configurable:true,get:()=>Infinity});rangeMedia.dispatchEvent(new Event('durationchange'))")
    assert page.evaluate("player.state.isLive && seek.disabled && root.querySelector('.audio-player__seek-area').dataset.timeline==='progress'")
    page.evaluate("delete rangeMedia.duration;rangeMedia.dispatchEvent(new Event('durationchange'))")
    assert page.evaluate("player.state.duration===30 && !seek.disabled && root.querySelector('.audio-player__seek-area').dataset.timeline==='waveform'")
    print('PASS: unknown duration retains native range seeking; live stays disabled; real metadata restores waveform')

    # Use the actual mounted view and owned media element, with deterministic
    # native range getters to test changes independently of network timing.
    buffer_checks=page.evaluate('''()=>{
      const area=root.querySelector('.audio-player__seek-area');
      const progress=root.querySelector('.audio-player__buffer');
      const ranges=pairs=>({length:pairs.length,start:i=>pairs[i][0],end:i=>pairs[i][1]});
      let buffered=ranges([[0,6],[9,12]]),seekable=ranges([[0,30]]),duration=30;
      for(const [name,get] of Object.entries({buffered:()=>buffered,seekable:()=>seekable,duration:()=>duration}))
        Object.defineProperty(rangeMedia,name,{configurable:true,get});
      const publish=()=>rangeMedia.dispatchEvent(new Event('progress'));
      const read=()=>({value:progress.value,max:progress.max,hidden:progress.hidden,
        fraction:parseFloat(area.style.getPropertyValue('--_audio-buffer-value')),mode:area.dataset.timeline});
      const savedGet=area.style.getPropertyValue;
      let reads=0;
      const sessionBefore=()=>player.state.buffered;
      const snapshots=[];
      try{
        publish();snapshots.push(read());
        const initial=sessionBefore(),session=player.beginScrub();
        try{
          area.style.getPropertyValue=function(name){
            if(name==='--_audio-buffer-value')reads++;
            return savedGet.call(this,name);
          };
          for(let i=1;i<=100;i++)session.preview(5+i*.009);
          if(player.state.buffered!==initial)throw Error('fixture lost immutable range identity');
        }finally{area.style.getPropertyValue=savedGet;session.cancel();}
        // Buffer contents alone change.
        buffered=ranges([[0,10],[14,16]]);publish();snapshots.push(read());
        // Remove/restore waveform without changing source, duration or ranges.
        const waveform=player.state.currentTrack.waveform;
        player.setPlaylist(player.state.playlist.withUpdatedTrack({...player.state.currentTrack,waveform:undefined}));
        snapshots.push(read());
        player.setPlaylist(player.state.playlist.withUpdatedTrack({...player.state.currentTrack,waveform}));
        snapshots.push(read());
        // Partial seekable interval falls back to progress, then only its
        // start and end change while duration and buffered identity remain.
        seekable=ranges([[0,20]]);publish();snapshots.push(read());
        seekable=ranges([[2,20]]);publish();snapshots.push(read());
        seekable=ranges([[2,22]]);publish();snapshots.push(read());
        duration=40;publish();snapshots.push(read());
        duration=NaN;publish();snapshots.push(read());
        duration=Infinity;publish();snapshots.push(read());
        return {reads,snapshots};
      }finally{
        area.style.getPropertyValue=savedGet;
        delete rangeMedia.buffered;delete rangeMedia.seekable;delete rangeMedia.duration;publish();
      }
    }''')
    assert buffer_checks['reads']==0, buffer_checks
    expected=[
        (9,30,True,20,'waveform'),
        (12,30,True,100/3,'waveform'),
        (12,30,False,100/3,'progress'),
        (12,30,True,100/3,'waveform'),
        (12,30,False,50,'progress'),
        (12,30,False,800/18,'progress'),
        (12,30,False,40,'progress'),
        (12,40,False,40,'progress'),
        (1,1,True,40,'progress'),
        (1,1,True,0,'progress'),
    ]
    for actual,(value,maximum,hidden,fraction,mode) in zip(buffer_checks['snapshots'],expected,strict=True):
        assert actual['value']==value and actual['max']==maximum and actual['hidden']==hidden and actual['mode']==mode, buffer_checks
        assert abs(actual['fraction']-fraction)<.001, buffer_checks
    print('PASS: unchanged buffer projection avoids reads; buffer, seek bounds, duration and timeline changes invalidate it')

    # A successful direct native seek may be quantized to its current
    # position. Even without a new snapshot, repair the initiating range.
    no_op_seek=page.evaluate('''()=>{
      let actual=5,writes=0,mode='noop';
      const holder=document.createElement('div');document.querySelector('#host').append(holder);
      const other=mountView(holder,player,{layout:'standard',timeline:'progress'});
      const inputs=[seek,holder.querySelector('.audio-player__seek')];
      const area=root.querySelector('.audio-player__seek-area');
      const results=[];
      try{
        Object.defineProperty(rangeMedia,'currentTime',{configurable:true,get:()=>actual,set(value){
          writes++;
          if(mode==='throw')throw new DOMException('Native seek unavailable','InvalidStateError');
          if(mode==='change')actual=value;
        }});
        rangeMedia.dispatchEvent(new Event('timeupdate'));
        const capture=before=>({
          same:player.state===before,position:player.state.currentTime,
          inputs:inputs.map(node=>node.valueAsNumber),
          fill:parseFloat(area.style.getPropertyValue('--_audio-range-value')),
          writes
        });
        for(const [nextMode,value] of [['noop','5.0001'],['change','7'],['throw','8']]){
          mode=nextMode;const before=player.state;
          seek.value=value;seek.dispatchEvent(new Event('input',{bubbles:true}));
          results.push(capture(before));
        }
        return results;
      }finally{
        delete rangeMedia.currentTime;
        other.destroy();holder.remove();
      }
    }''')
    for actual,(same,position,writes) in zip(no_op_seek,[(True,5,1),(False,7,2),(True,7,3)],strict=True):
        assert actual['same']==same and actual['position']==position and actual['inputs']==[position,position] and actual['writes']==writes, no_op_seek
        assert abs(actual['fill']-position/30*100)<.001, no_op_seek
    print('PASS: direct seek no-op, changed position and rejected seek keep both native inputs synchronized')

    # A player embedded in a host form must not have its native controls
    # reset, even when moved under a different form after mounting.
    reset()
    page.evaluate('player.seek(5);player.setVolume(.125)')
    page.wait_for_function('!player.state.seeking&&Math.abs(player.state.currentTime-5)<.2')
    forms=page.evaluate('''()=>{
      const results=[];
      const volume=root.querySelector('.audio-player__volume');
      const session=player.beginScrub();session.preview(7);
      try{
        for(const id of ['','host-form']){
          const form=document.createElement('form');form.id=id;
          const field=document.createElement('input');field.name='host-field';field.defaultValue='initial';
          document.querySelector('#host').append(form);form.append(field,holder);
          field.value='edited';
          const before=player.state;
          form.reset();
          results.push({host:field.value,seek:seek.valueAsNumber,volume:volume.valueAsNumber,
            seekOwner:seek.form===null,volumeOwner:volume.form===null,
            snapshot:player.state===before,preview:player.state.scrubTime,
            fields:[...new FormData(form).keys()]});
          form.before(holder);form.remove();
        }
      }finally{session.cancel();}
      return results;
    }''')
    for actual in forms:
        assert actual=={'host':'initial','seek':7,'volume':.125,'seekOwner':True,'volumeOwner':True,
                       'snapshot':True,'preview':7,'fields':['host-field']}, forms
    page.evaluate('''()=>{const form=document.createElement('form');document.querySelector('#host').append(form);form.append(holder);form.reset();seek.focus();}''')
    page.keyboard.press('ArrowRight')
    page.wait_for_function('!player.state.seeking&&player.state.scrubTime===null&&Math.abs(player.state.currentTime-10)<.2')
    assert page.evaluate("Math.abs(seek.valueAsNumber-10)<.2&&root.querySelector('.audio-player__volume').valueAsNumber===.125")
    print('PASS: host form reset preserves playback and preview controls, form data and keyboard seeking')

    # Retained immutable rows must not read DOM attributes on metadata edits
    # or moves. Count the reads, not just mutations (which miss no-op reads).
    reset()
    unchanged=page.evaluate('''()=>{
      const b=row('b'),c=row('c'),a=row('a');
      const original=b.getAttribute;let reads=0;
      b.getAttribute=function(name){reads++;return original.call(this,name);};
      try{
        player.setPlaylist(player.state.playlist.withUpdatedTrack({...player.state.playlist.get('c'),title:'Renamed',artist:'Author'}));
        const metadata=row('c')===c&&c.querySelector('.audio-player__track-title').textContent==='Renamed'&&
          c.querySelector('.audio-player__track-artist').textContent==='Author'&&
          c.getAttribute('aria-label')==='Play: Renamed — Author';
        player.setPlaylist(player.state.playlist.withMovedTrack('b',0));
        const moved=root.querySelector('.audio-player__list').firstElementChild.contains(b)&&row('a')===a;
        player.setPlaylist(player.state.playlist.withUpdatedTrack({...player.state.playlist.get('b'),waveform:[.8,.1]}));
        return {reads,metadata,moved};
      }finally{b.getAttribute=original;}
    }''')
    assert unchanged=={'reads':0,'metadata':True,'moved':True}, unchanged
    page.evaluate("player.select('b')")
    assert page.evaluate("row('b').getAttribute('aria-current')==='true'&&!row('a').hasAttribute('aria-current')")
    page.evaluate("player.setPlaylist(player.state.playlist.withUpdatedTrack({...player.state.currentTrack,title:'Selected',artist:''}))")
    assert page.evaluate("row('b').getAttribute('aria-label')==='Play: Selected'&&row('b').querySelector('.audio-player__track-artist').hidden")
    print('PASS: unchanged and waveform-only rows avoid metadata DOM reads; selection and labels remain synchronized')
    print('PASS: stable DOM during 100 previews:',records)
    page.evaluate('player.destroy();URL.revokeObjectURL(src)')
    assert not errors, errors
    print('PASS: closed-shadow focus, empty fallback, reentrant scrub cancellation, detached gesture and teardown')
    browser.close()
