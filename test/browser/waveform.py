"""Real-media, responsive waveform and per-instance theming checks in Chromium."""
import os
import io
import wave
import re
from pathlib import Path
from playwright.sync_api import TimeoutError as PlaywrightTimeoutError, sync_playwright
from launch import launch_browser
from choice_helpers import choose_theme

root = Path(__file__).resolve().parents[2]
files = {name: (root / 'src' / name).read_text() for name in (
    'waveform.js', 'playlist.js', 'playback-order.js', 'player.js', 'waveform-loader.js', 'index.js', 'view-graphics.js', 'view-choice.js', 'view.js'
)}
html = (root / 'demo' / 'index.html').read_text()
html = re.sub(r'<link rel="stylesheet"[^>]+>', '', html)
html = re.sub(r'<script type="module"[^>]+></script>', '', html)

with sync_playwright() as playwright:
    browser = launch_browser(playwright)
    page = browser.new_page(viewport={'width': 760, 'height': 1000}, color_scheme='light')
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.set_content(html)
    page.add_style_tag(content=(root / 'src' / 'styles.css').read_text())
    page.add_style_tag(content=(root / 'demo' / 'demo.css').read_text())
    page.evaluate(r'''async ({files, demo}) => {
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
      const linked = demo.replace(/(from ['"])\.\.\/src\/(.*?)['"]/g, (_, prefix, dependency) => prefix + urls[dependency] + "'");
      // Expose the test composition only in the harness, not in production.
      const moduleUrl = URL.createObjectURL(new Blob([linked+'\nexport {player,views,unbindWaveforms};'], {type:'text/javascript'}));
      const {player,views,unbindWaveforms} = await import(moduleUrl);
      window.player=player;window.views=views;window.unbindWaveforms=unbindWaveforms;
      window.mountAudioPlayer=(await import(urls['view.js'])).mountAudioPlayer;
    }''', {'files': files, 'demo': (root / 'demo' / 'demo.js').read_text()})
    try:
        page.wait_for_function("player.state.status==='ready' && document.querySelector('#compact [data-timeline=waveform]')",timeout=10000)
    except PlaywrightTimeoutError as error:
        diagnostics=page.evaluate("""()=>({status:player.state.status,duration:player.state.duration,
          seekable:player.state.seekable,native:nativeSnapshot(),events:mediaTrace})""")
        raise AssertionError(f'Initial waveform metadata did not settle: {diagnostics}') from error
    compact = page.locator('#compact')
    standard = page.locator('#standard')
    expanded = page.locator('#expanded')
    assert compact.locator('.audio-player__waveform:visible').count() == 1
    assert expanded.locator('.audio-player__waveform:visible').count() == 1
    assert standard.locator('.audio-player__waveform:visible').count() == 0
    assert compact.locator('.audio-player__waveform > svg rect').count() == 80
    assert page.evaluate('new Set([...document.querySelectorAll("#compact .audio-player__waveform > svg rect")].map(r=>r.getAttribute("height"))).size > 10')
    # Relative scaling is the default, with independent absolute opt-out per view.
    # Check SVG values, actual pixel height, both paint layers and untouched PCM.
    assert page.evaluate('''()=>{
      const peaks=player.state.currentTrack.waveform, reference=Math.max(...peaks);
      const graphic=document.querySelector('#compact .audio-player__waveform');
      const bars=[...graphic.querySelectorAll(':scope > svg rect')];
      const played=[...graphic.querySelectorAll('.audio-player__waveform-played rect')];
      const matches=bars.every((r,i)=>Math.abs(+r.getAttribute('height')-Math.max(6,(peaks[i]/reference)*94))<1e-8 &&
        r.getAttribute('height')===played[i]?.getAttribute('height') &&
        Math.abs(+r.getAttribute('y')+(+r.getAttribute('height'))/2-50)<1e-8);
      const fills=Math.max(...bars.map(r=>r.getBoundingClientRect().height))/graphic.getBoundingClientRect().height;
      const host=document.createElement('div');document.body.append(host);
      let absolute;
      try{
        absolute=mountAudioPlayer(host,player,{layout:'standard',waveformScale:'absolute'});
        const raw=[...host.querySelectorAll('.audio-player__waveform > svg rect')];
        return reference>0 && reference<.75 && matches && fills>.9 && raw.length===bars.length &&
          raw.every((r,i)=>Math.abs(+r.getAttribute('height')-Math.max(6,peaks[i]*94))<1e-8) &&
          player.state.currentTrack.waveform===peaks;
      }finally{absolute?.destroy();host.remove();}
    }''')
    assert page.evaluate('''()=>{
      const host=document.createElement('div');
      for(const waveformScale of ['invalid',null,1]){
        try{mountAudioPlayer(host,player,{waveformScale});return false;}
        catch(error){if(error.name!=='TypeError'||host.childNodes.length)return false;}
      }
      return true;
    }''')
    assert compact.get_by_role('button', name='More controls').get_attribute('aria-expanded') == 'false'
    assert compact.get_by_role('button', name='Next track').count() == 0
    compact.get_by_role('button', name='More controls').click()
    assert compact.get_by_role('button', name='More controls').get_attribute('aria-expanded') == 'true'
    assert compact.get_by_role('button', name='Next track').is_visible()
    compact.get_by_role('button', name='More controls').click()
    seek = compact.get_by_role('slider', name='Seek')
    seek.focus()
    page.evaluate('seekWrites.length=0;mediaTrace.length=0')
    page.keyboard.press('End')
    page.wait_for_function('player.state.currentTime > 11.8')
    assert page.evaluate('seekWrites.length===1 && seekWrites[0]===12'), page.evaluate('seekWrites')
    page.wait_for_function("!player.state.seeking || player.state.status==='error'")
    if page.evaluate("player.state.status==='error'"):
        # scrub.py independently verifies exact-end native failures and
        # recovery. Require the actual native error and matching classification.
        assert page.evaluate("""((observedMedia.error?.code===3 && player.state.error.code==='decode' && !player.state.error.recoverable) ||
          (observedMedia.error?.code===2 && player.state.error.code==='network' && player.state.error.recoverable)) &&
          player.state.currentTime===12 && !player.state.seeking && !player.state.buffering &&
          !player.state.playPending && player.state.currentTrack.id==='demo-0'"""), page.evaluate('({state:player.state,native:nativeSnapshot()})')
        page.evaluate('player.stop()')
        page.wait_for_function("""player.state.status==='ready' && !player.state.error &&
          player.state.duration===12 && player.state.seekable.some(r=>r.start<=0 && r.end>=12)""")
        page.evaluate('player.seek(7)')
        page.wait_for_function('!player.state.seeking && Math.abs(player.state.currentTime-7)<.2')
    seek.focus()
    before_home=page.evaluate("""()=>({state:player.state,native:nativeSnapshot(),
      focus:document.activeElement?.className,disabled:document.querySelector('#compact .audio-player__seek').disabled})""")
    page.evaluate('seekWrites.length=0')
    page.keyboard.press('Home')
    try:
        page.wait_for_function('!player.state.seeking && player.state.currentTime < .2 && !player.state.error',timeout=5000)
    except PlaywrightTimeoutError as error:
        diagnostics=page.evaluate("""()=>({state:player.state,native:nativeSnapshot(),writes:seekWrites,events:mediaTrace,
          focus:document.activeElement?.className,disabled:document.querySelector('#compact .audio-player__seek').disabled})""")
        # Remove playlist/waveform arrays from the report; native diagnostics
        # and the selected occurrence are sufficient.
        for snapshot in (before_home,diagnostics):
            snapshot['state'].pop('playlist',None)
            snapshot['state'].pop('currentTrack',None)
        raise AssertionError(f'Home did not settle: before={before_home}; after={diagnostics}') from error
    assert page.evaluate('seekWrites.length===1 && seekWrites[0]===0'), page.evaluate('seekWrites')
    seek.locator('..').click(position={'x':seek.bounding_box()['width']*.75,'y':seek.bounding_box()['height']/2})
    page.wait_for_function('Math.abs(player.state.currentTime-9)<.6')
    page.evaluate("player.seek(5); window.bar=document.querySelector('#compact .audio-player__waveform > svg rect')")
    assert page.evaluate("Math.abs(parseFloat(document.querySelector('#compact .audio-player__waveform').style.getPropertyValue('--_audio-progress'))-5/12*100)<1")
    compact.get_by_role('button', name='Play', exact=True).click()
    page.wait_for_function("player.state.status==='playing' && player.state.currentTime > 5.3")
    assert page.evaluate("bar===document.querySelector('#compact .audio-player__waveform > svg rect')")
    compact.get_by_role('button', name='Pause', exact=True).click()
    # Theme choices are per view and host overrides inherit through the component.
    choose_theme(page,'dark')
    assert compact.locator('.audio-player').evaluate('(e)=>getComputedStyle(e).backgroundColor') == 'rgb(28, 30, 34)'
    assert page.evaluate("""(()=>{try{views[0].setTheme('invalid')}catch(e){return e.name==='TypeError' && document.querySelector('#compact .audio-player').dataset.theme==='dark'}return false})()""")
    page.evaluate("views[0].setTheme('light')")
    assert compact.locator('.audio-player').evaluate('(e)=>getComputedStyle(e).backgroundColor') == 'rgb(255, 255, 255)'
    assert expanded.locator('.audio-player').evaluate('(e)=>getComputedStyle(e).backgroundColor') == 'rgb(28, 30, 34)'
    choose_theme(page,'light')
    page.locator('#custom').check()
    assert compact.get_by_role('button', name='Play', exact=True).evaluate('(e)=>getComputedStyle(e).backgroundColor') == 'rgb(0, 106, 96)'
    page.evaluate("document.querySelector('#compact').style.setProperty('--audio-accent','#a63c19')")
    assert compact.get_by_role('button', name='Play', exact=True).evaluate('(e)=>getComputedStyle(e).backgroundColor') == 'rgb(166, 60, 25)'
    assert expanded.get_by_role('button', name='Play', exact=True).evaluate('(e)=>getComputedStyle(e).backgroundColor') == 'rgb(0, 106, 96)'
    page.evaluate("document.querySelector('#compact').style.removeProperty('--audio-accent')")
    page.locator('#custom').uncheck()
    page.evaluate("document.querySelector('#compact').style.setProperty('--audio-color-scheme','dark')")
    assert compact.locator('.audio-player').evaluate('(e)=>getComputedStyle(e).colorScheme')=='dark'
    page.evaluate("document.querySelector('#compact').style.removeProperty('--audio-color-scheme')")
    choose_theme(page,'auto')
    page.emulate_media(color_scheme='dark')
    assert expanded.locator('.audio-player').evaluate('(e)=>getComputedStyle(e).backgroundColor') == 'rgb(28, 30, 34)'
    page.emulate_media(color_scheme='light')
    # Container-width reflow (not just viewport breakpoint).
    for width in [320, 360, 760, 1200]:
        page.set_viewport_size({'width':width,'height':1000})
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), width
        assert compact.locator('.audio-player').evaluate('(e)=>e.scrollWidth<=e.clientWidth+1'), width
    page.set_viewport_size({'width':760,'height':1000})
    if os.environ.get('AUDIO_SCREENSHOT'):
        page.screenshot(path=os.environ['AUDIO_SCREENSHOT'],full_page=True)
    # The demo analyzes uploaded audio on demand, without starting playback.
    fixture=io.BytesIO()
    with wave.open(fixture,'wb') as audio:
        audio.setnchannels(1);audio.setsampwidth(2);audio.setframerate(16000)
        audio.writeframes((8192).to_bytes(2,'little',signed=True)*16000)
    page.evaluate("""()=>{window.demoDecoderCalls=0;window.OfflineAudioContext=class{constructor(){demoDecoderCalls++;throw Error('Local-file waveform must not invoke native decoder');}};}""")
    page.locator('#files').set_input_files({'name':'voice.wav','mimeType':'audio/wav','buffer':fixture.getvalue()})
    page.wait_for_function("player.state.currentTrack.title==='voice.wav' && player.state.currentTrack.waveform?.length===96 && player.state.status==='ready'")
    assert compact.locator('.audio-player__waveform:visible').count()==1
    assert page.evaluate('player.state.currentTrack.waveform.every(v=>Math.abs(v-.25)<.001)')
    assert page.evaluate('''[...document.querySelectorAll('#compact .audio-player__waveform > svg rect')].every(r=>+r.getAttribute('height')===94)''')
    assert page.evaluate('demoDecoderCalls===0')
    # Missing peaks never produce decorative fake bars; the native slider remains.
    page.evaluate("unbindWaveforms();player.setPlaylist(player.state.playlist.withUpdatedTrack({id:player.state.currentTrack.id,src:player.state.currentTrack.src,title:'No peaks'}))")
    assert compact.locator('.audio-player__waveform:visible').count() == 0
    assert compact.get_by_role('slider',name='Seek').is_enabled()
    page.evaluate("views[0].destroy();window.destroyedTheme=(()=>{try{views[0].setTheme('dark')}catch(e){return e.name}})()")
    assert page.evaluate("destroyedTheme==='InvalidStateError'")
    assert expanded.locator('.audio-player').count() == 1
    assert not errors, errors
    page.evaluate('views[1].destroy();views[2].destroy();player.destroy()')
    print('PASS: real waveform peaks, native keyboard seeking, stable geometry, fallback, three layouts, themes, inherited overrides, 320px reflow and disposal')
    browser.close()
