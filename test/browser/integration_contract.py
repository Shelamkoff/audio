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
      window.setup=()=>{
        window.view?.destroy();window.player?.destroy();
        window.player=createAudioPlayer({preload:'none',playlist:new Playlist([{id:'good',src:validSrc,title:'Valid'},{id:'bad',src:invalidSrc,title:'Invalid'}])});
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
    # A real, current control failure must still be displayed and the control
    # must keep the authoritative value. A newer successful command clears it.
    page.evaluate('''()=>{
      const descriptor=Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,'volume');
      try {
        Object.defineProperty(HTMLMediaElement.prototype,'volume',{...descriptor,set(){throw Error('unsupported volume');}});
        const slider=host.querySelector('.audio-player__volume');slider.value='.5';slider.dispatchEvent(new Event('input',{bubbles:true}));
      } finally {Object.defineProperty(HTMLMediaElement.prototype,'volume',descriptor);}
    }''')
    assert page.locator('.audio-player__status').inner_text()=='Unable to complete audio action'
    assert page.evaluate("player.state.volume===1&&Number(host.querySelector('.audio-player__volume').value)===1")
    page.get_by_role('button',name='Mute',exact=True).click()
    assert page.locator('.audio-player__status').is_hidden()
    page.evaluate('view.destroy();player.destroy()')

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
      p.setVolume(.5);p.destroy();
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
