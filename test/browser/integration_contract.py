"""Embedding contracts with native media: stale errors and atomic mount failure."""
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
    audio.setnchannels(1)
    audio.setsampwidth(2)
    audio.setframerate(8000)
    audio.writeframes(bytes(8000 * 2 * 5))

with sync_playwright() as playwright:
    browser = launch_browser(playwright)
    page = browser.new_page()
    page.set_default_timeout(5000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.set_content('<main id="host"><p id="keep">Host content</p></main>')
    page.evaluate(r'''async ({files,wav})=>{
      const urls={};
      for(const [name,source] of Object.entries(files)){
        const linked=source.replace(/(from ['"])\.\/(.*?)['"]/g,(_,prefix,dependency)=>prefix+urls[dependency]+"'");
        urls[name]=URL.createObjectURL(new Blob([linked],{type:'text/javascript'}));
      }
      const {Playlist,createAudioPlayer}=await import(urls['index.js']);
      const {mountAudioPlayer}=await import(urls['view.js']);
      for(const url of Object.values(urls))URL.revokeObjectURL(url);
      window.createPlayer=createAudioPlayer;window.Playlist=Playlist;window.mount=mountAudioPlayer;
      window.host=document.querySelector('#host');
      window.validSrc=URL.createObjectURL(new Blob([Uint8Array.from(atob(wav),c=>c.charCodeAt(0))],{type:'audio/wav'}));
      window.invalidSrc=URL.createObjectURL(new Blob(['not audio'],{type:'audio/wav'}));
      window.setup=(empty=false)=>{
        window.view?.destroy();window.player?.destroy();
        const create=document.createElement;
        document.createElement=function(tag,...args){
          const node=create.call(this,tag,...args);
          if(tag==='audio')window.ownedMedia=node;
          return node;
        };
        try{window.player=createAudioPlayer({preload:'none',playlist:new Playlist(empty?[]:[{id:'good',src:validSrc,title:'Valid'},{id:'bad',src:invalidSrc,title:'Invalid'}])});}
        finally{document.createElement=create;}
        window.view=mountAudioPlayer(host,player);
      };
    }''', {'files':files, 'wav':base64.b64encode(fixture.getvalue()).decode()})

    page.evaluate('''()=>{setup();window.statusTrace=[];const status=host.querySelector('.audio-player__status');
      const descriptor=Object.getOwnPropertyDescriptor(Node.prototype,'textContent');
      Object.defineProperty(status,'textContent',{get(){return descriptor.get.call(this);},set(value){statusTrace.push([player.state.currentTrack?.id,value]);descriptor.set.call(this,value);}});
      player.subscribe(state=>{
      if(state.status==='error'&&state.currentTrack.id==='bad')player.select('good');
    });}''')
    page.get_by_role('button', name='Play: Invalid', exact=True).click()
    page.wait_for_function("player.state.currentTrack?.id==='good'&&!player.state.playPending")
    # The failed play promise belongs to the old source, not the ready track.
    page.wait_for_timeout(50)
    assert page.locator('.audio-player__status').inner_text() != 'Unable to complete audio action', page.locator('.audio-player__status').inner_text()
    assert page.evaluate('statusTrace.every(([id,value])=>id!=="good"||value!=="Unable to complete audio action")')
    assert page.evaluate('player.state.error===null')
    page.get_by_role('button', name='Play', exact=True).click()
    page.wait_for_function("player.state.status==='playing'&&!player.state.playPending")
    assert page.locator('.audio-player__status').is_hidden()
    # Probe the real native implementation, including native mixer
    # quantization. The controller exposes the actual value; only small
    # interior deviations are accepted, and the endpoints remain exact.
    native_volume=page.evaluate('''()=>{
      const slider=host.querySelector('.audio-player__volume'),observations=[];
      for(const requested of [0,.125,.4,.5,.1234,.99999,1]){
        let error=null;
        try{player.setVolume(requested);}catch(value){error=value.name;}
        observations.push({requested,error,native:ownedMedia.volume,state:player.state.volume,slider:slider.valueAsNumber,
          float32:Math.fround(requested)});
      }
      return observations;
    }''')
    print('Native volume observations:',native_volume)
    for observation in native_volume:
        assert observation['error'] in (None,'NotSupportedError'), observation
        assert observation['native']==observation['state'], observation
        # Some engines serialize native ranges to 15 significant digits.
        assert abs(observation['slider']-observation['state'])<=1e-14, observation
        requested,actual=observation['requested'],observation['state']
        acceptable=actual==requested if requested in (0,1) else abs(actual-requested)<=0.00005
        if acceptable:
            assert observation['error'] is None, observation
        else:
            assert observation['error']=='NotSupportedError', observation

    # The real playback/mixer probe is complete. Test deterministic control
    # failure on a fresh empty controller so unrelated playback completion
    # or error events cannot replace its action-status message.
    page.evaluate('''()=>{
      setup(true);
      let actual=.1234,fail=false,writes=0,quantized=null;
      Object.defineProperty(ownedMedia,'volume',{configurable:true,get:()=>actual,set(value){
        writes++;if(fail)throw Error('unsupported volume');actual=quantized??value;
      }});
      window.volumeFixture={get actual(){return actual;},get writes(){return writes;},reject(){fail=true;},quantize(value){quantized=value;}};
      player.setVolume(.1234);
      window.secondHolder=document.createElement('div');host.append(secondHolder);
      window.secondView=mount(secondHolder,player,{layout:'standard'});
    }''')
    assert page.evaluate("""player.state.volume===.1234 &&
      [...host.querySelectorAll('.audio-player__volume')].every(slider=>slider.valueAsNumber===.1234)""")
    # Verify native range semantics for non-grid-aligned values.
    slider=page.get_by_role('slider',name='Volume',exact=True).first
    slider.focus()
    slider.press('ArrowRight')
    assert page.evaluate("player.state.volume>.1234&&player.state.volume<=1")
    slider.press('Home')
    assert page.evaluate('player.state.volume===0')
    slider.press('End')
    assert page.evaluate('player.state.volume===1')
    page.evaluate('player.setVolume(.1234)')
    # Time-only/settings publications must not keep writing a rounded range.
    writes=page.evaluate('''()=>{
      const sliders=[...host.querySelectorAll('.audio-player__volume')];
      const descriptor=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value');
      let writes=0;
      try{
        for(const node of sliders)Object.defineProperty(node,'value',{configurable:true,get(){return descriptor.get.call(this);},
          set(value){writes++;descriptor.set.call(this,value);}});
        for(let i=0;i<100;i++)player.setMuted(i%2===0);
        return writes;
      }finally{for(const node of sliders)delete node.value;}
    }''')
    assert writes==0, f'unnecessary volume assignments: {writes}'

    # Force the decimal serialization observed in WebKit on both native
    # inputs, independently of platform. The controller's number must stay
    # exact, while repeated publications must not retry a representable value.
    rounded=page.evaluate('''()=>{
      const sliders=[...host.querySelectorAll('.audio-player__volume')];
      const descriptor=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value');
      const target=.39999160170555115;
      let writes=0;
      try{
        for(const node of sliders)Object.defineProperty(node,'value',{configurable:true,get(){return descriptor.get.call(this);},
          set(value){writes++;descriptor.set.call(this,Number(value).toPrecision(15));}});
        player.setVolume(target);
        const initialWrites=writes;
        const represented=sliders.map(slider=>slider.valueAsNumber);
        const controller=player.state.volume;
        for(let i=0;i<100;i++)player.setMuted(i%2===0);
        const redundant=writes-initialWrites;
        // A successful user action can be quantized back to the current
        // volume without creating any state notification.
        volumeFixture.quantize(target);
        const before=player.state;
        sliders[0].value='.4';sliders[0].dispatchEvent(new Event('input',{bubbles:true}));
        const noOp={sameSnapshot:player.state===before,volume:player.state.volume,
          inputs:sliders.map(slider=>slider.valueAsNumber),error:host.querySelector('.audio-player__status').textContent};
        return {initialWrites,represented,controller,redundant,noOp};
      }finally{
        volumeFixture.quantize(null);
        for(const node of sliders)delete node.value;
        player.setVolume(.1234);
      }
    }''')
    assert rounded['initialWrites']==2 and rounded['redundant']==0, rounded
    assert rounded['controller']==0.39999160170555115, rounded
    assert all(abs(value-rounded['controller'])<=1e-14 for value in rounded['represented']), rounded
    assert rounded['noOp']=={'sameSnapshot':True,'volume':rounded['controller'],'inputs':rounded['represented'],'error':''}, rounded
    print('PASS: native range serialization is stable; successful quantized no-op restores the initiating input')

    # A current rejected command must restore both the exact effective volume
    # and its native slider while exposing the error on the initiating view.
    rejected_volume=page.evaluate('''()=>{
      volumeFixture.reject();window.beforeVolumeWrites=volumeFixture.writes;
      const slider=host.querySelector('.audio-player__volume');slider.value='.5';slider.dispatchEvent(new Event('input',{bubbles:true}));
      return {message:host.querySelector('.audio-player__status').textContent,status:player.state.status,error:player.state.error};
    }''')
    assert rejected_volume=={'message':'Unable to complete audio action','status':'empty','error':None}, rejected_volume
    assert page.evaluate("""volumeFixture.writes===beforeVolumeWrites+1 &&
      volumeFixture.actual===.1234 && player.state.volume===.1234 &&
      [...host.querySelectorAll('.audio-player__volume')].every(slider=>slider.valueAsNumber===.1234)""")
    page.get_by_role('button',name='Mute',exact=True).first.click()
    assert page.locator('.audio-player__status').first.is_hidden()
    page.evaluate('secondView.destroy();secondHolder.remove();delete ownedMedia.volume;view.destroy();player.destroy()')
    print('PASS: exact fractional volume, native keyboard input, no redundant slider writes and rejected command rollback')

    # Controller-originated failures are represented by state, not by a
    # second generic view error. A host may synchronously retry the same
    # resource from the failure notification before the old promise reacts.
    same_source=page.evaluate('''async()=>{
      setup();
      const p=player,m=ownedMedia;
      const status=host.querySelector('.audio-player__status'),messages=[];
      const descriptor=Object.getOwnPropertyDescriptor(Node.prototype,'textContent');
      Object.defineProperty(status,'textContent',{get(){return descriptor.get.call(this);},
        set(value){messages.push(value);descriptor.set.call(this,value);}});
      let paused=true,attempts=[],retry=null,retried=false;
      Object.defineProperties(m,{
        paused:{configurable:true,get:()=>paused},
        readyState:{configurable:true,get:()=>4},
        error:{configurable:true,get:()=>null}
      });
      m.play=()=>{paused=false;return new Promise((resolve,reject)=>attempts.push({resolve,reject}));};
      m.pause=()=>{paused=true;};
      const off=p.subscribe(state=>{
        if(state.error&&!retried){retried=true;retry=p.play();void retry.catch(()=>{});}
      });
      const play=host.querySelector('.audio-player__button--primary');
      try{
        play.click();paused=true;
        attempts[0].reject(new DOMException('first attempt denied','NotAllowedError'));
        for(let i=0;i<8;i++)await Promise.resolve();
        const pending={attempts:attempts.length,pending:p.state.playPending,error:p.state.error,
          message:status.textContent,stale:messages.includes('Unable to complete audio action')};
        if(attempts[1]){attempts[1].resolve();await retry;}
        for(let i=0;i<8;i++)await Promise.resolve();
        const success={status:p.state.status,hidden:status.hidden,error:p.state.error};
        p.pause();play.click();paused=true;
        attempts.at(-1).reject(new DOMException('current attempt denied','NotAllowedError'));
        for(let i=0;i<8;i++)await Promise.resolve();
        return {pending,success,current:{code:p.state.error?.code,message:status.textContent},
          stale:messages.includes('Unable to complete audio action')};
      }finally{
        off();for(const attempt of attempts)attempt.resolve();
        view.destroy();p.destroy();
      }
    }''')
    assert same_source['pending']=={'attempts':2,'pending':True,'error':None,'message':'','stale':False}, same_source
    assert same_source['success']=={'status':'playing','hidden':True,'error':None}, same_source
    assert same_source['current']=={'code':'not-allowed','message':'Playback requires permission or a user gesture'}, same_source
    assert same_source['stale'] is False, same_source
    print('PASS: same-source host retry suppresses stale native rejection, current error remains localized')

    # Structural label objects (including class getters) customize only the
    # documented labels; inherited invalid values still fail before mounting.
    localized = page.evaluate('''()=>{
      const p=createPlayer(), holder=document.createElement('div');host.append(holder);
      let reads=0, unrelated=0, view;
      class Labels {
        get play(){reads++;return 'Lecture';}
        get unrelated(){unrelated++;return 'ignored';}
      }
      try {
        view=mount(holder,p,{labels:new Labels()});
        const label=holder.querySelector('.audio-player__button--primary').getAttribute('aria-label');
        const volume=holder.querySelector('.audio-player__volume').getAttribute('aria-label');
        view.destroy();
        let invalid='';
        try{mount(holder,p,{labels:Object.create({play:42})});}catch(error){invalid=error.name;}
        return {label,volume,reads,unrelated,invalid,children:holder.childElementCount};
      }finally{view?.destroy();p.destroy();holder.remove();}
    }''')
    assert localized == {'label':'Lecture','volume':'Volume','reads':1,'unrelated':0,'invalid':'TypeError','children':0}, localized

    # Optional translations commonly come from a spread or class accessor.
    # An undefined translation is unspecified; it must not prevent mounting.
    partial_labels = page.evaluate('''()=>{
      const p=createPlayer(), holder=document.createElement('div');host.append(holder);
      let reads=0;
      const outcomes=[];
      class Labels {
        get play(){reads++;return undefined;}
        get volume(){return 'Lautstarke';}
      }
      try {
        for(const labels of [{play:undefined,volume:'Lautstarke'},
              Object.create({play:undefined,volume:'Lautstarke'}),new Labels()]){
          const view=mount(holder,p,{labels});
          try {
            outcomes.push([holder.querySelector('.audio-player__button--primary').getAttribute('aria-label'),
              holder.querySelector('.audio-player__volume').getAttribute('aria-label')]);
          }finally{view.destroy();}
        }
        let invalid='';
        try{mount(holder,p,{labels:{play:null}});}catch(error){invalid=error.name;}
        return {outcomes,reads,invalid,children:holder.childElementCount};
      }finally{p.destroy();holder.remove();}
    }''')
    assert partial_labels == {'outcomes': [['Play','Lautstarke']]*3, 'reads':1,'invalid':'TypeError','children':0}, partial_labels

    # Mount failure must release all window listeners and preserve host content.
    # A host may destroy a player synchronously while its view options are read.
    failed = page.evaluate('''()=>{
      const p=createPlayer();const signals=[];
      const original=window.addEventListener;
      window.addEventListener=function(type,callback,options){
        if(type==='blur'&&options?.signal)signals.push(options.signal);
        return original.call(this,type,callback,options);
      };
      let name='';
      try{mount(host,p,{get labels(){p.destroy();return {};}});}catch(error){name=error.name;}
      finally{window.addEventListener=original;p.destroy();}
      return {name,live:signals.filter(s=>!s.aborted).length};
    }''')
    assert failed == {'name':'InvalidStateError','live':0}, failed
    # Even a subscriber registration failure after constructing controls must
    # release the global event handler. Test the rollback, not only the early check.
    failed = page.evaluate('''()=>{
      const p=createPlayer(),signals=[];const add=window.addEventListener;
      window.addEventListener=function(type,callback,options){if(type==='blur'&&options?.signal)signals.push(options.signal);return add.call(this,type,callback,options);};
      p.subscribe=()=>{throw Error('subscription failed');};let message='';
      try{mount(host,p);}catch(error){message=error.message;}
      finally{window.addEventListener=add;p.destroy();}
      return {message,live:signals.filter(s=>!s.aborted).length};
    }''')
    assert failed == {'message':'subscription failed','live':0}, failed
    # Failure after subscription (host append throws) must also roll back.
    failed = page.evaluate('''()=>{
      const p=createPlayer(),signals=[];const add=window.addEventListener,append=host.append;
      window.addEventListener=function(type,callback,options){if(type==='blur'&&options?.signal)signals.push(options.signal);return add.call(this,type,callback,options);};
      host.append=function(node){append.call(this,node);throw Error('host append failed');};
      let message='';
      try{mount(host,p);}catch(error){message=error.message;}
      finally{window.addEventListener=add;host.append=append;}
      p.setMuted(true);p.destroy();
      return {message,live:signals.filter(s=>!s.aborted).length};
    }''')
    assert failed == {'message':'host append failed','live':0}, failed
    assert page.locator('.audio-player').count()==0
    assert page.locator('#keep').inner_text()=='Host content'
    # All views share the controller's explicitly validated resource base,
    # even when an iframe has its own document.baseURI. An artwork-only rebase
    # must publish a new snapshot without interrupting playback.
    page.route('https://example.test/**',lambda route:route.fulfill(status=200,content_type='image/svg+xml',body='<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'))
    page.evaluate('''()=>{
      window.base=document.createElement('base');base.href='https://example.test/one/';document.head.append(base);
      window.artPlayer=createPlayer({playlist:new Playlist([{id:'art',src:validSrc,artwork:'cover.svg'}])});
      window.artView=mount(host,artPlayer,{showArtwork:true});
      window.frame=document.createElement('iframe');document.body.append(frame);
      const doc=frame.contentDocument,otherBase=doc.createElement('base');otherBase.href='https://example.test/iframe/';doc.head.append(otherBase);
      window.frameView=mount(doc.body,artPlayer,{showArtwork:true});
      window.hiddenHolder=document.createElement('div');host.append(hiddenHolder);window.hiddenView=mount(hiddenHolder,artPlayer);
      window.artImages=()=>[host.querySelector('.audio-player__artwork'),doc.querySelector('.audio-player__artwork')];
    }''')
    assert page.evaluate("artImages().every(img=>img.getAttribute('src')==='https://example.test/one/cover.svg')"),page.evaluate("artImages().map(img=>img.getAttribute('src'))")
    assert page.evaluate("!hiddenHolder.querySelector('img').hasAttribute('src')")
    page.get_by_role('button',name='Play',exact=True).first.click()
    page.wait_for_function("artPlayer.state.status==='playing'&&!artPlayer.state.playPending")
    page.evaluate("window.beforeArtTrack=artPlayer.state.currentTrack;window.beforeArtTime=artPlayer.state.currentTime;base.href='https://example.test/two/';artPlayer.setPlaylist(artPlayer.state.playlist)")
    assert page.evaluate("artImages().every(img=>img.getAttribute('src')==='https://example.test/two/cover.svg')")
    assert page.evaluate("artPlayer.state.currentTrack===beforeArtTrack&&artPlayer.state.status==='playing'&&artPlayer.state.currentTime>=beforeArtTime")
    page.evaluate("artPlayer.setPlaylist(artPlayer.state.playlist.withUpdatedTrack({...artPlayer.state.currentTrack,artwork:undefined}))")
    assert page.evaluate("artImages().every(img=>img.hidden&&!img.hasAttribute('src'))")
    page.evaluate('artView.destroy();frameView.destroy();hiddenView.destroy();artPlayer.destroy();frame.remove();base.remove();hiddenHolder.remove()')
    page.evaluate('URL.revokeObjectURL(validSrc);URL.revokeObjectURL(invalidSrc)')
    assert not errors, errors
    print('PASS: stale playback errors, transactional mount cleanup and host content preservation')
    browser.close()
