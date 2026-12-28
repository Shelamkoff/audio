"""DOM view integration checks with real seekable HTTP audio."""
import io
import os
from pathlib import Path
import wave
from playwright.sync_api import TimeoutError as PlaywrightTimeoutError, sync_playwright
from launch import launch_browser
from media_server import serve_wav

root = Path(__file__).resolve().parents[2]
files = {name: (root / 'src' / name).read_text() for name in (
    'waveform.js', 'playlist.js', 'playback-order.js', 'player.js', 'waveform-loader.js', 'index.js', 'view-graphics.js', 'view-choice.js', 'view.js'
)}
fixture = io.BytesIO()
with wave.open(fixture, 'wb') as audio:
    audio.setnchannels(1)
    audio.setsampwidth(2)
    audio.setframerate(8000)
    audio.writeframes(bytes(8000 * 2 * 10))

with serve_wav(fixture.getvalue()) as base, sync_playwright() as playwright:
    browser = launch_browser(playwright)
    page = browser.new_page(viewport={'width': 360, 'height': 850})
    page_errors = []
    page.on('pageerror', lambda error: page_errors.append(str(error)))
    page.goto(base + '/', timeout=10000)
    page.set_content('<main id="first"><p id="keep">Host content</p></main><main id="second"></main>')
    page.add_style_tag(content=(root / 'src' / 'styles.css').read_text())
    page.evaluate(r'''async ({files}) => {
      // Observe the actual native audio element without replacing its media
      // state or event semantics. Keep a bounded trace for failure reports.
      const nativeCreate=document.createElement.bind(document);
      const time=Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,'currentTime');
      window.mediaTrace=[];window.seekWrites=[];
      window.nativeSnapshot=()=>{const m=window.observedMedia;if(!m)return null;
        return {time:m.currentTime,duration:m.duration,paused:m.paused,ended:m.ended,seeking:m.seeking,
          readyState:m.readyState,networkState:m.networkState,error:m.error?.code,
          seekable:m.readyState===0?null:Array.from({length:m.seekable.length},(_,i)=>[m.seekable.start(i),m.seekable.end(i)]),
          buffered:Array.from({length:m.buffered.length},(_,i)=>[m.buffered.start(i),m.buffered.end(i)])};};
      Object.defineProperty(HTMLMediaElement.prototype,'currentTime',{...time,set(value){
        if(this===window.observedMedia)seekWrites.push(value);return time.set.call(this,value);
      }});
      document.createElement=function(tag,...args){
        const node=nativeCreate(tag,...args);
        if(tag==='audio'&&!window.observedMedia){
          window.observedMedia=node;
          for(const event of ['loadstart','loadedmetadata','durationchange','canplay','playing','waiting','pause','ended','error','seeking','seeked','emptied']){
            node.addEventListener(event,()=>{mediaTrace.push({event,...nativeSnapshot()});if(mediaTrace.length>40)mediaTrace.shift();});
          }
        }
        return node;
      };
      const urls = {};
      for (const [name, source] of Object.entries(files)) {
        const linked = source.replace(/(from ['"])\.\/(.*?)['"]/g, (_, prefix, dependency) => prefix + urls[dependency] + "'");
        urls[name] = URL.createObjectURL(new Blob([linked], {type:'text/javascript'}));
      }
      const {Playlist, createAudioPlayer} = await import(urls['index.js']);
      const {mountAudioPlayer} = await import(urls['view.js']);
      const src = new URL('/voice.wav',location.href).href;
      window.src = src;
      window.player = createAudioPlayer({playlist:new Playlist([
        {id:'a',src,title:'<img src=x onerror=alert(1)>',artist:'First artist'},
        {id:'b',src,title:'Second track'}
      ])});
      window.v1 = mountAudioPlayer(document.querySelector('#first'), player, {layout:'playlist'});
      window.v2 = mountAudioPlayer(document.querySelector('#second'), player, {layout:'compact',labels:{errorUnsupported:'Audio format unavailable',errorDecode:'Audio format unavailable'}});
    }''', {'files':files})
    first = page.locator('#first')
    second = page.locator('#second')
    try:
        page.wait_for_function("player.state.status==='ready' && Math.abs(player.state.duration-10)<.1 && player.state.seekable.some(r=>r.start<=.1 && r.end>=9.9)", timeout=10000)
    except PlaywrightTimeoutError as error:
        diagnostics=page.evaluate("""()=>({status:player.state.status,duration:player.state.duration,
          seekable:player.state.seekable,native:nativeSnapshot(),events:mediaTrace})""")
        raise AssertionError(f'Initial HTTP metadata did not settle: {diagnostics}') from error
    assert first.locator('.audio-player__track').count() == 2
    assert second.locator('.audio-player__track').count() == 0
    assert first.get_by_text('<img src=x onerror=alert(1)>', exact=True).count() == 2
    assert first.locator('img:not([hidden])').count() == 0
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    assert first.get_by_role('button', name='Previous track').is_disabled()
    first.get_by_role('button', name='Play', exact=True).focus()
    page.keyboard.press('Enter')
    page.wait_for_function("player.state.status==='playing' && !player.state.playPending")
    assert second.get_by_role('button', name='Pause', exact=True).is_visible()
    page.evaluate("window.row=document.querySelector('#first .audio-player__track')")
    page.wait_for_function('player.state.currentTime > .4')
    assert page.evaluate("row===document.querySelector('#first .audio-player__track')")
    page.evaluate('mediaTrace.length=0;window.beforeSwitch=nativeSnapshot()')
    first.get_by_role('button', name='Next track').click()
    page.wait_for_function("player.state.currentTrack.id==='b' && player.state.status==='playing'")
    assert first.locator('[aria-current=true] .audio-player__track-title').inner_text() == 'Second track'
    assert first.locator('[aria-current=true] .audio-player__track-icon').get_attribute('data-icon') == 'pause'
    assert first.locator('[aria-current=true]').get_attribute('aria-label') == 'Pause: Second track'
    # Playing does not imply the complete seekable range is available yet.
    # Require the actual 10-second WAV and the target of the later keyboard
    # seek before pausing; never replace the native ranges or relax the seek.
    try:
        page.wait_for_function("""player.state.currentTrack.id==='b' &&
          player.state.status==='playing' && Math.abs(player.state.duration-10)<.1 &&
          player.state.seekable.length===1 && player.state.seekable[0].start<=.1 &&
          player.state.seekable[0].end>=7""", timeout=5000)
    except PlaywrightTimeoutError as error:
        diagnostics = page.evaluate("""() => {
          const {status,currentTime,duration,seekable,buffered,error}=player.state;
          return {status,currentTime,duration,seekable,buffered,error,
            before:window.beforeSwitch,native:nativeSnapshot(),events:mediaTrace};
        }""")
        raise AssertionError(f'Second track did not expose the expected seekable range: {diagnostics}') from error
    first.get_by_role('button', name='Pause', exact=True).click()
    assert page.evaluate("player.state.status==='paused'")
    first.get_by_role('button', name='Shuffle').click()
    assert first.get_by_role('button', name='Shuffle').get_attribute('aria-pressed') == 'true'
    first.get_by_role('button', name='Repeat: Off').click()
    assert page.evaluate("player.state.repeat==='all'")
    first.get_by_role('combobox', name='Playback speed').click()
    first.get_by_role('option', name='1.5×', exact=True).click()
    assert page.evaluate('player.state.playbackRate===1.5')
    first.get_by_role('button', name='Mute', exact=True).click()
    assert page.evaluate('player.state.muted')
    assert first.get_by_role('button', name='Mute', exact=True).get_attribute('aria-pressed') == 'true'
    first.get_by_role('slider', name='Seek').fill('2')
    assert abs(page.evaluate('player.state.currentTime') - 2) < .3
    first.get_by_role('slider', name='Seek').focus()
    page.keyboard.press('ArrowRight')
    assert abs(page.evaluate('player.state.currentTime') - 7) < .3
    page.keyboard.press('Home')
    assert page.evaluate('player.state.currentTime') < .3
    page.evaluate("window.focusedRow=document.querySelector('#first [data-track-id=b]');focusedRow.focus()")
    page.evaluate("player.setPlaylist(player.state.playlist.withUpdatedTrack({id:'b',src,title:'Renamed',waveform:[.3,.5]}))")
    assert page.evaluate("focusedRow===document.querySelector('#first [data-track-id=b]') && document.activeElement===focusedRow")
    page.evaluate("player.setPlaylist(player.state.playlist.withMovedTrack('b',0))")
    assert page.evaluate("focusedRow===document.querySelector('#first .audio-player__track') && document.activeElement===focusedRow")
    assert first.get_by_text('Renamed', exact=True).count() == 2
    page.evaluate("player.setPlaylist(player.state.playlist.withoutTrack('b'))")
    assert page.evaluate("document.activeElement===document.querySelector('#first [data-track-id=a]')")
    page.set_viewport_size({'width': 1000, 'height': 850})
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    page.evaluate('v1.destroy();v1.destroy()')
    assert first.locator('.audio-player').count() == 0
    assert first.locator('#keep').count() == 1
    assert page.evaluate("player.state.status!=='destroyed'")
    assert second.get_by_role('button', name='Play', exact=True).is_enabled()
    page.evaluate("window.invalidSrc=URL.createObjectURL(new Blob(['not audio'],{type:'audio/wav'}));player.setPlaylist(player.state.playlist.withUpdatedTrack({id:'a',src:invalidSrc}))")
    second.get_by_role('button',name='Play',exact=True).click()
    page.wait_for_function("player.state.status==='error'")
    assert second.get_by_role('status').inner_text()=='Audio format unavailable'
    page.evaluate('player.destroy();URL.revokeObjectURL(invalidSrc)')
    assert second.get_by_role('button', name='Play', exact=True).is_disabled()
    page.evaluate('v2.destroy()')
    assert second.locator('.audio-player').count() == 0
    assert not page_errors, page_errors
    print('PASS: view playback, two layouts, two views, accessible controls, safe text, stable rows, theme layout, independent teardown')
    browser.close()
