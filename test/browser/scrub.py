"""Real native-media pointer scrubbing and rendered UX geometry checks."""
import os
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


def mount(page):
    page.set_content(html)
    page.add_style_tag(content=(root / 'src' / 'styles.css').read_text())
    page.add_style_tag(content=(root / 'demo' / 'demo.css').read_text())
    page.evaluate(r'''async ({files, demo}) => {
      const mediaPrototype=HTMLMediaElement.prototype;
      const currentTime=Object.getOwnPropertyDescriptor(mediaPrototype,'currentTime');
      window.writes=[];window.plays=0;
      Object.defineProperty(mediaPrototype,'currentTime',{...currentTime,set(value){writes.push({value,paused:this.paused});return currentTime.set.call(this,value);}});
      const nativePlay=mediaPrototype.play;
      mediaPrototype.play=function(){window.nativeMedia=this;plays++;return nativePlay.call(this);};
      // Independent native control, using the same bytes and original methods.
      // Its play and seek operations must not affect controller counters.
      window.makeEndProbe=source=>{
        const probe=document.createElement('audio');
        probe.preload='metadata';probe.src=source;probe.load();
        const button=document.createElement('button');
        button.textContent='Native end seek probe';
        button.addEventListener('click',()=>nativePlay.call(probe).catch(error=>{window.probePlayError=error.name;}));
        document.body.append(button);
        window.endProbe=probe;
        window.probeSeek=value=>currentTime.set.call(probe,value);
        window.disposeEndProbe=()=>{probe.pause();probe.removeAttribute('src');probe.load();button.remove();delete window.endProbe;delete window.probeSeek;};
      };
      const urls = {};
      for (const [name, source] of Object.entries(files)) {
        const linked=source.replace(/(from ['"])\.\/(.*?)['"]/g,(_,prefix,dependency)=>prefix+urls[dependency]+"'");
        urls[name]=URL.createObjectURL(new Blob([linked],{type:'text/javascript'}));
      }
      const linked=demo.replace(/(from ['"])\.\.\/src\/(.*?)['"]/g,(_,prefix,dependency)=>prefix+urls[dependency]+"'");
      const moduleUrl=URL.createObjectURL(new Blob([linked+'\nexport {player,views};'],{type:'text/javascript'}));
      const {player,views}=await import(moduleUrl);window.player=player;window.views=views;
    }''', {'files':files, 'demo':(root / 'demo' / 'demo.js').read_text()})
    page.wait_for_function("player.state.status==='ready' && document.querySelector('#compact [data-timeline=waveform]')")


def center(rect):
    return rect['y'] + rect['height'] / 2


def drag_start(page, slider, start_fraction=.25):
    slider.scroll_into_view_if_needed()
    box = slider.bounding_box()
    y = center(box)
    page.mouse.move(box['x'] + box['width'] * start_fraction, y)
    page.mouse.down()
    return box, y


with sync_playwright() as playwright:
    browser = launch_browser(playwright)
    # A finite, non-preset speed must not consume the track metadata at
    # narrow widths, including when artwork and enlarged text are present.
    fit=browser.new_page(viewport={'width':320,'height':1000})
    fit.set_content('<style>body{margin:0;font-family:system-ui,sans-serif}</style><main></main>')
    fit.add_style_tag(content=(root / 'src' / 'styles.css').read_text())
    fit.evaluate(r'''async files=>{
      const urls={};
      for(const [name,source] of Object.entries(files)){
        const linked=source.replace(/(from ['"])\.\/(.*?)['"]/g,(_,prefix,dependency)=>prefix+urls[dependency]+"'");
        urls[name]=URL.createObjectURL(new Blob([linked],{type:'text/javascript'}));
      }
      const {Playlist,createAudioPlayer}=await import(urls['index.js']);
      const {mountAudioPlayer}=await import(urls['view.js']);
      for(const url of Object.values(urls))URL.revokeObjectURL(url);
      // A one-second, silent, native PCM resource; no media getter doubles.
      const bytes=new Uint8Array(44+16000),data=new DataView(bytes.buffer);
      for(const [offset,label] of [[0,'RIFF'],[8,'WAVE'],[12,'fmt '],[36,'data']])
        for(const [index,char] of [...label].entries())bytes[offset+index]=char.charCodeAt(0);
      data.setUint32(4,bytes.length-8,true);data.setUint32(16,16,true);
      data.setUint16(20,1,true);data.setUint16(22,1,true);data.setUint32(24,8000,true);
      data.setUint32(28,16000,true);data.setUint16(32,2,true);data.setUint16(34,16,true);
      data.setUint32(40,16000,true);
      const src=URL.createObjectURL(new Blob([bytes],{type:'audio/wav'}));
      const artwork=URL.createObjectURL(new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="blue"/></svg>'],{type:'image/svg+xml'}));
      const player=createAudioPlayer({playlist:new Playlist([{id:'short',title:'Audio',src,artwork}])});
      window.fitPlayer=player;let view;
      window.fitMount=async ({layout,rate,scale,dir})=>{
        view?.destroy();document.documentElement.style.fontSize=scale;document.documentElement.dir=dir;
        player.setPlaybackRate(rate);
        const host=document.querySelector('main');view=mountAudioPlayer(host,player,{layout,showArtwork:true});
        const image=host.querySelector('img');await image.decode();
        const title=host.querySelector('.audio-player__title'),value=host.querySelector('.audio-choice__value');
        const metadata=title.parentElement,utilities=host.querySelector('.audio-player__utilities');
        const m=metadata.getBoundingClientRect(),u=utilities.getBoundingClientRect();
        return {rate:player.state.playbackRate,display:value.textContent,artwork:image.naturalWidth,
          titleHeight:title.getBoundingClientRect().height,lineHeight:parseFloat(getComputedStyle(title).lineHeight),
          labelOverflow:value.scrollWidth-value.clientWidth,overlap:Math.min(m.right,u.right)-Math.max(m.left,u.left),
          overflow:host.firstElementChild.scrollWidth-host.firstElementChild.clientWidth};
      };
      window.fitDispose=()=>{view?.destroy();player.destroy();URL.revokeObjectURL(src);URL.revokeObjectURL(artwork)};
    }''',files)
    fit.wait_for_function("fitPlayer.state.status==='ready'")
    for width in (320,360):
        fit.set_viewport_size({'width':width,'height':1000})
        for scale in ('100%','200%'):
            for direction in ('ltr','rtl'):
                for layout in ('compact','standard','playlist'):
                    for rate in (1,4/3):
                        result=fit.evaluate('fitMount',{'layout':layout,'rate':rate,'scale':scale,'dir':direction})
                        assert result['rate']==rate and result['artwork']==8, result
                        assert result['display']==fit.evaluate('(rate)=>String(rate)+"×"',rate), result
                        assert result['titleHeight']<=result['lineHeight']+1, (width,scale,direction,layout,rate,result)
                        assert result['labelOverflow']<=1 and result['overlap']<=0.75 and result['overflow']<=1, result
    fit.evaluate('fitDispose()');fit.close()
    print('PASS: narrow player metadata remains legible with artwork and exact custom speed, at enlarged text and in RTL')
    page = browser.new_page(viewport={'width': 900, 'height': 1100}, color_scheme='dark')
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    mount(page)
    compact = page.locator('#compact')
    standard = page.locator('#standard')
    expanded = page.locator('#expanded')
    # Exact centerlines, borderlessness, usable hit areas and row geometry.
    for scheme in ['dark', 'light']:
        choose_theme(page,scheme)
        assert page.evaluate('getComputedStyle(document.documentElement).colorScheme')==scheme
        colors=page.evaluate("[getComputedStyle(document.body).backgroundColor,getComputedStyle(document.body).color]")
        def luminance(rgb):
            values=[int(n)/255 for n in re.findall(r'\d+',rgb)[:3]]
            return sum(w*(v/12.92 if v<=.04045 else ((v+.055)/1.055)**2.4) for w,v in zip((.2126,.7152,.0722),values))
        assert colors[0].startswith('rgb(') and colors[1].startswith('rgb('), colors
        bg,fg=map(luminance,colors)
        assert (max(bg,fg)+.05)/(min(bg,fg)+.05)>=4.5, (scheme,colors)
        assert (bg>.5)==(scheme=='light'), (scheme,colors)
        for width in [320, 360, 480, 900, 1200]:
            page.set_viewport_size({'width':width,'height':1100})
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), (scheme,width)
            for view in (compact,standard,expanded):
                play = view.locator('.audio-player__button--primary')
                seek_area = view.locator('.audio-player__seek-area')
                visual = view.locator('.audio-player__waveform:visible')
                target = visual if visual.count() else seek_area
                assert abs(center(play.bounding_box())-center(target.bounding_box()))<=.75, (scheme,width,view)
                assert play.bounding_box()['width']>=44 and play.bounding_box()['height']>=44
                assert view.locator('.audio-player__seek').bounding_box()['height']>=44
                assert view.locator('.audio-player').evaluate('(e)=>getComputedStyle(e).borderTopWidth')=='0px'
                assert view.locator('.audio-player__rate').evaluate('(e)=>getComputedStyle(e).borderTopWidth')=='0px'
            for row in expanded.locator('.audio-player__track').all():
                assert row.bounding_box()['height']>=44
                assert row.evaluate('(e)=>getComputedStyle(e).borderTopWidth')=='0px'
    page.set_viewport_size({'width':900,'height':1100})
    choose_theme(page,'dark')
    # Inspect the actual custom progress track in Chromium and Firefox.
    rail = standard.locator('.audio-player__seek')
    # WebKit/Chromium may expose the host style through pseudo getComputedStyle;
    # the explicit CSS tokens are separately checked and screenshots inspected.
    assert rail.evaluate('(e)=>getComputedStyle(e).getPropertyValue("--_audio-rail-height").trim()') == '6px'
    assert rail.evaluate('(e)=>getComputedStyle(e).appearance')=='none'
    # Clicking the center of the visual thumb must not jump the media position.
    page.set_viewport_size({'width':480,'height':1100})
    page.evaluate('player.seek(1.2);writes.length=0')
    box=rail.bounding_box()
    rail.locator('..').click(position={'x':7+(box['width']-14)*.1,'y':box['height']/2})
    assert abs(page.evaluate('player.state.currentTime')-1.2)<.06
    assert page.evaluate('writes.length===1 && player.state.status==="paused"')
    # Theme-supplied dimensions must also preserve the pointer/rail geometry.
    page.evaluate("document.querySelector('#standard').style.setProperty('--audio-progress-thumb-size','24px');document.querySelector('#standard').style.setProperty('--audio-progress-height','8px');player.seek(10.8);writes.length=0")
    painted=standard.locator('.audio-player__progress-rail');painted_box=painted.bounding_box();box=rail.bounding_box()
    assert abs(painted_box['width']-(box['width']-24))<.75
    assert painted_box['height']==8
    assert abs(center(painted_box)-center(standard.locator('.audio-player__button--primary').bounding_box()))<.75
    rail.locator('..').click(position={'x':painted_box['x']-box['x']+painted_box['width']*.9,'y':box['height']/2})
    assert abs(page.evaluate('player.state.currentTime')-10.8)<.06
    assert page.evaluate('writes.length===1 && player.state.status==="paused"')
    page.evaluate("document.querySelector('#standard').style.removeProperty('--audio-progress-thumb-size');document.querySelector('#standard').style.removeProperty('--audio-progress-height')")
    page.set_viewport_size({'width':900,'height':1100})
    # For both timeline modes, perform a real mouse drag while native media plays.
    for view in (compact,standard):
        page.evaluate('player.seek(1)')
        compact.get_by_role('button',name='Play',exact=True).click()
        page.wait_for_function("player.state.status==='playing' && !player.state.playPending")
        page.evaluate('writes.length=0;window.beforePlays=plays')
        slider=view.get_by_role('slider',name='Seek')
        box,y=drag_start(page,slider)
        assert page.evaluate("nativeMedia.paused && player.state.status==='paused' && player.state.scrubTime!==null")
        stopped=page.evaluate('player.state.currentTime')
        page.mouse.move(box['x']+box['width']*.75,y,steps=25)
        assert page.evaluate('writes.length===0 && nativeMedia.paused && plays===beforePlays')
        assert abs(page.evaluate('player.state.currentTime')-stopped)<.08
        assert abs(page.evaluate('player.state.scrubTime')-9)<.2
        for other in (compact,standard,expanded):
            assert abs(float(other.get_by_role('slider',name='Seek').input_value())-9)<.2
        assert view.locator('.audio-player__seek-area').evaluate('(e)=>getComputedStyle(e).outlineStyle')=='none'
        assert view.locator('.audio-player__seek-area').evaluate('(e)=>getComputedStyle(e,"::after").content')=='none'
        page.mouse.up()
        page.wait_for_function("player.state.status==='playing' && !player.state.playPending && player.state.scrubTime===null")
        assert page.evaluate('writes.length===1 && writes[0].paused && plays===beforePlays+1'), page.evaluate('writes')
        compact.get_by_role('button',name='Pause',exact=True).click()
        assert abs(page.evaluate('player.state.currentTime')-9)<.5
    # Paused click performs a single seek and does not restart playback.
    page.evaluate('writes.length=0;window.beforePlays=plays')
    slider=standard.get_by_role('slider',name='Seek')
    box=slider.bounding_box();slider.locator('..').click(position={'x':box['width']*.25,'y':box['height']/2})
    assert page.evaluate("writes.length===1 && writes[0].paused && plays===beforePlays && player.state.status==='paused'")
    assert abs(page.evaluate('player.state.currentTime')-3)<.2
    # A host may consume a pointer press in capture, for example to pan a timeline.
    page.evaluate("""document.addEventListener('pointerdown', event => event.preventDefault(),
        {capture:true,once:true})""")
    page.evaluate('writes.length=0')
    drag_start(page, slider, .75)
    assert page.evaluate('player.state.scrubTime===null'), 'consumed press started a preview'
    page.mouse.up()
    assert page.evaluate('writes.length===0')
    # Releasing the main button while another stays down produces pointermove.
    page.evaluate("""document.addEventListener('pointerdown', e => { window.dragId=e.pointerId },
        {capture:true,once:true})""")
    box,y=drag_start(page,slider,.5)
    assert page.evaluate('player.state.scrubTime!==null')
    slider.evaluate("""(seek,x)=>seek.parentElement.dispatchEvent(new PointerEvent('pointermove',
        {bubbles:true,pointerType:'mouse',pointerId:dragId,button:0,buttons:2,clientX:x}))""",
        box['x']+box['width']*.75)
    assert page.evaluate('player.state.scrubTime===null'), 'secondary button kept the scrub active'
    page.mouse.up()
    assert page.evaluate('writes.length===0')
    # Escape cancels a real drag without committing, even after pointerup.
    # An enclosing editor/dialog must not receive the consumed Escape key.
    page.evaluate("window.hostEscapes=0;document.addEventListener('keydown',event=>{if(event.key==='Escape')hostEscapes++;})")
    compact.get_by_role('button',name='Play',exact=True).click()
    page.wait_for_function("player.state.status==='playing' && !player.state.playPending")
    page.evaluate('writes.length=0;window.beforePlays=plays')
    box,y=drag_start(page,compact.get_by_role('slider',name='Seek'))
    page.mouse.move(box['x']+box['width']*.8,y,steps=10)
    page.keyboard.press('Escape');page.mouse.up()
    page.wait_for_function("player.state.status==='playing' && player.state.scrubTime===null")
    assert page.evaluate('writes.length===0 && plays===beforePlays+1 && hostEscapes===0')
    # Once the gesture ends, Escape belongs to the host again.
    page.keyboard.press('Escape')
    assert page.evaluate('hostEscapes===1')
    compact.get_by_role('button',name='Pause',exact=True).click()
    # Keyboard cue is retained, no rectangular outline.
    seek=compact.get_by_role('slider',name='Seek');seek.focus();page.keyboard.press('Home')
    area=compact.locator('.audio-player__seek-area')
    cue=lambda: area.evaluate('(e)=>getComputedStyle(e,"::after").content') != 'none'
    assert cue(), area.evaluate('e=>({keyboard:e.dataset.keyboard,pointer:e.dataset.pointer,focus:e.querySelector("input").matches(":focus"),focusVisible:e.querySelector("input").matches(":focus-visible")})')
    assert area.evaluate('(e)=>getComputedStyle(e).outlineStyle')=='none'
    # A pointer action must hide the keyboard cue even on an already
    # focused slider; the next handled key restores it, and blur clears it.
    box,y=drag_start(page,seek)
    assert not cue()
    page.mouse.up()
    assert not cue()
    page.keyboard.press('Home')
    assert cue()
    standard.get_by_role('button',name='Play',exact=True).focus()
    assert not cue() and area.get_attribute('data-keyboard') is None
    # Holding a seek key must not stream native seek writes while audio plays.
    page.evaluate('player.seek(1)')
    compact.get_by_role('button',name='Play',exact=True).click()
    page.wait_for_function("player.state.status==='playing' && !player.state.playPending")
    seek.focus();page.evaluate('writes.length=0;window.beforePlays=plays')
    for _ in range(10):page.keyboard.down('ArrowRight')
    assert page.evaluate('writes.length===0 && nativeMedia.paused && player.state.scrubTime===12')
    page.keyboard.up('ArrowRight')
    assert page.evaluate('writes.length===1 && player.state.scrubTime===null && nativeMedia.paused && plays===beforePlays')
    # Resolve the actual native operation, not merely the synchronous write.
    # A native media failure is acceptable only if independently reproduced
    # on the very same recording without the controller, with the same code.
    assert page.evaluate('writes[0].value===12 && writes[0].paused')
    try:
        page.wait_for_function("""(player.state.status==='error' && nativeMedia.error) ||
          (!nativeMedia.seeking && !nativeMedia.error && !player.state.seeking &&
           player.state.seekable.some(r=>r.start<=1 && r.end>=1) &&
           Array.from({length:nativeMedia.seekable.length},(_,i)=>i).some(i=>
             nativeMedia.seekable.start(i)<=1 && nativeMedia.seekable.end(i)>=1))""", timeout=5000)
    except PlaywrightTimeoutError as error:
        diagnostics=page.evaluate("""() => ({
          status:player.state.status, time:player.state.currentTime,
          duration:player.state.duration, seekable:player.state.seekable,
          native:{time:nativeMedia.currentTime,duration:nativeMedia.duration,
            seeking:nativeMedia.seeking,ended:nativeMedia.ended,
            readyState:nativeMedia.readyState,error:nativeMedia.error?.code,
            seekable:Array.from({length:nativeMedia.seekable.length},(_,i)=>
              [nativeMedia.seekable.start(i),nativeMedia.seekable.end(i)])}
        })""")
        raise AssertionError(f'Native end seek did not settle: {diagnostics}') from error
    assert page.evaluate('writes.length===1 && nativeMedia.paused && plays===beforePlays')
    if page.evaluate("player.state.status==='error'"):
        native_code=page.evaluate('nativeMedia.error.code')
        assert page.evaluate("""(nativeMedia.error.code===3 && player.state.error.code==='decode' && !player.state.error.recoverable ||
          nativeMedia.error.code===2 && player.state.error.code==='network' && player.state.error.recoverable) &&
          !player.state.seeking && !player.state.playPending && !player.state.buffering &&
          player.state.currentTrack.id==='demo-0' && player.state.currentTime===12"""), page.evaluate("""({
          state:{status:player.state.status,time:player.state.currentTime,duration:player.state.duration,
            seeking:player.state.seeking,pending:player.state.playPending,buffering:player.state.buffering,error:player.state.error},
          native:{time:nativeMedia.currentTime,duration:nativeMedia.duration,paused:nativeMedia.paused,
            seeking:nativeMedia.seeking,error:nativeMedia.error?{code:nativeMedia.error.code,message:nativeMedia.error.message}:null},
          writes,plays,beforePlays
        })""")
        page.evaluate('makeEndProbe(player.state.currentSource)')
        try:
            page.wait_for_function('endProbe.readyState>=1 && endProbe.duration===12 && endProbe.seekable.length>0')
            page.evaluate('probeSeek(1)')
            page.wait_for_function('!endProbe.seeking && !endProbe.error && Math.abs(endProbe.currentTime-1)<.05')
            page.get_by_role('button',name='Native end seek probe').click()
            page.wait_for_function('!endProbe.paused && endProbe.currentTime>1.02')
            page.evaluate('endProbe.pause();probeSeek(endProbe.duration)')
            page.wait_for_function('endProbe.error || !endProbe.seeking',timeout=5000)
            assert page.evaluate('code=>endProbe.error?.code===code', native_code), page.evaluate("""({
              duration:endProbe.duration,time:endProbe.currentTime,seeking:endProbe.seeking,
              error:endProbe.error?.code,playError:window.probePlayError
            })""")
        finally:
            page.evaluate('disposeEndProbe()')
        # Explicit recovery must reload the selected track without autoplay.
        page.evaluate('player.stop()')
        page.wait_for_function("""player.state.status==='ready' && !player.state.error &&
          !player.state.seeking && player.state.seekable.some(r=>r.start<=1 && r.end>=1)""")
        assert page.evaluate("player.state.currentTrack.id==='demo-0' && nativeMedia.paused && plays===beforePlays")
        print(f'Native exact-end failure reproduced (code {native_code}); controller classification and explicit recovery verified.')
    else:
        assert page.evaluate('Math.abs(player.state.currentTime-12)<.02 && !player.state.error')
    # Escape cancels a held seek key; its later release must not commit.
    page.evaluate('player.seek(1)');compact.get_by_role('button',name='Play',exact=True).click()
    page.wait_for_function("player.state.status==='playing' && !player.state.playPending")
    seek.focus();page.evaluate('writes.length=0;window.beforePlays=plays')
    page.keyboard.down('ArrowRight');page.keyboard.press('Escape');page.keyboard.up('ArrowRight')
    page.wait_for_function("player.state.status==='playing' && !player.state.playPending")
    assert page.evaluate('writes.length===0 && plays===beforePlays+1 && player.state.scrubTime===null && hostEscapes===1')
    compact.get_by_role('button',name='Pause',exact=True).click()
    # Focus loss cancels a held seek key; stale keyup cannot seek or play.
    seek.focus();page.evaluate('writes.length=0;window.beforePlays=plays')
    page.keyboard.down('ArrowLeft')
    assert page.evaluate('player.state.scrubTime!==null && writes.length===0')
    standard.get_by_role('button',name='Play',exact=True).focus();page.keyboard.up('ArrowLeft')
    assert page.evaluate('player.state.scrubTime===null && writes.length===0 && plays===beforePlays')
    # Current row toggles playback rather than restarting the same source.
    current=expanded.locator('[aria-current=true]')
    current.click();page.wait_for_function("player.state.status==='playing'")
    assert current.locator('.audio-player__track-icon').get_attribute('data-icon')=='pause'
    current.click();assert page.evaluate("player.state.status==='paused'")
    # Superseding a drag with an explicit track change may not seek or resume it.
    page.evaluate('writes.length=0;window.beforePlays=plays')
    box,y=drag_start(page,compact.get_by_role('slider',name='Seek'))
    page.mouse.move(box['x']+box['width']*.6,y,steps=10)
    page.evaluate("player.select('demo-1')")
    page.mouse.up();page.wait_for_function("player.state.status==='ready' && player.state.currentTrack.id==='demo-1'")
    assert page.evaluate('writes.length===0 && plays===beforePlays && player.state.scrubTime===null')
    # 200% root text size + long text/labels: no lost content or page overflow.
    page.evaluate("document.documentElement.style.fontSize='200%';player.setPlaylist(player.state.playlist.withUpdatedTrack({...player.state.currentTrack,title:'A very long title with a long unbroken identifier '+ 'x'.repeat(60)}))")
    page.set_viewport_size({'width':320,'height':1100})
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
    assert page.evaluate('[...document.querySelectorAll(".audio-player")].every(e=>e.scrollWidth<=e.clientWidth+1)')
    page.evaluate("document.documentElement.style.fontSize='';player.setPlaylist(player.state.playlist.withUpdatedTrack({...player.state.currentTrack,title:'Slow phrases'}));player.seek(6)")
    page.set_viewport_size({'width':900,'height':1100})
    page.evaluate('document.activeElement?.blur();window.scrollTo(0,0)')
    if os.environ.get('AUDIO_DARK_SCREENSHOT'):page.screenshot(path=os.environ['AUDIO_DARK_SCREENSHOT'],full_page=True)
    choose_theme(page,'light');page.evaluate('document.activeElement?.blur();window.scrollTo(0,0)')
    if os.environ.get('AUDIO_LIGHT_SCREENSHOT'):page.screenshot(path=os.environ['AUDIO_LIGHT_SCREENSHOT'],full_page=True)
    # In forced colors, a highlighted control must contrast its keyboard
    # outline against its own surface, not against the ordinary player only.
    if os.environ.get('AUDIO_BROWSER', 'chromium') == 'chromium':
        def composite(color, background):
            parts = [float(part) for part in re.findall(r'[0-9.]+', color)]
            alpha = parts[3] if len(parts) == 4 else 1
            return [parts[i] * alpha + background[i] * (1 - alpha) for i in range(3)]

        def contrast(a, b):
            def brightness(rgb):
                values = [value / 255 for value in rgb]
                return sum(w * (v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4)
                           for w, v in zip((.2126, .7152, .0722), values))
            a, b = brightness(a), brightness(b)
            return (max(a, b) + .05) / (min(a, b) + .05)

        choose_theme(page, 'auto')
        for scheme in ('light', 'dark'):
            page.emulate_media(forced_colors='active', color_scheme=scheme)
            assert page.evaluate("matchMedia('(forced-colors: active)').matches")
            page.keyboard.press('Tab')
            for control in (compact.locator('.audio-player__button--primary'),
                            expanded.locator('.audio-player__track[aria-current="true"]'),
                            expanded.locator('.audio-player__track:not([aria-current])').first):
                page.mouse.move(0, 0)
                control.focus()
                for hovered in (False, True):
                    if hovered:
                        control.hover()
                    style = control.evaluate("""element => {
                      const css=getComputedStyle(element);
                      return {visible:element.matches(':focus-visible'),outline:css.outlineColor,
                         width:css.outlineWidth,style:css.outlineStyle,offset:css.outlineOffset,
                         bg:css.backgroundColor,root:getComputedStyle(element.closest('.audio-player')).backgroundColor};
                    }""")
                    surface = composite(style['root'], [255, 255, 255])
                    bg = composite(style['bg'], surface)
                    outline = composite(style['outline'], bg)
                    ratio = contrast(bg, outline)
                    assert style['visible'] and style['style'] == 'solid' and style['width'] == '2px' and style['offset'] == '-2px', (scheme, hovered, style)
                    assert ratio >= 3, (scheme, hovered, ratio, style)
        page.emulate_media(forced_colors='none')
        print('PASS: highlighted and ordinary keyboard focus contrasts in both system palettes, including hover')
    assert not errors, errors
    page.evaluate('views.forEach(v=>v.destroy());player.destroy()')
    # Real touch tap on the transparent range must use the same transaction.
    touch=browser.new_page(viewport={'width':360,'height':900},has_touch=True)
    mount(touch)
    seek=touch.locator('#compact').get_by_role('slider',name='Seek');seek.scroll_into_view_if_needed();box=seek.bounding_box()
    touch.evaluate("""()=>{
      window.touchEvents=[];
      const input=document.querySelector('#compact .audio-player__seek');
      const area=input.parentElement;
      for(const type of ['touchstart','touchend','touchcancel','pointerdown','pointermove',
        'pointerup','pointercancel','gotpointercapture','lostpointercapture','focus','blur','input','change','click']){
        document.addEventListener(type,event=>{
          if(event.composedPath().includes(area))touchEvents.push({
            type:event.type,pointerType:event.pointerType,button:event.button,
            primary:event.isPrimary,focused:document.activeElement===input,
            disabled:input.disabled,prevented:event.defaultPrevented,
            preview:player.state.scrubTime,writes:writes.length,plays
          });
        },{capture:true});
      }
    }""")
    touch.touchscreen.tap(box['x']+box['width']*.6,center(box))
    try:
        touch.wait_for_function('writes.length>=1 && player.state.scrubTime===null',timeout=2000)
    except PlaywrightTimeoutError:
        pass
    assert touch.evaluate('writes.length===1 && player.state.scrubTime===null && plays===0'), touch.evaluate("""({
      writes,plays,time:player.state.currentTime,preview:player.state.scrubTime,
      status:player.state.status,events:touchEvents
    })""")
    assert abs(touch.evaluate('player.state.currentTime')-7.2)<.3
    # The native range remains accessible for non-pointer input events.
    touch.evaluate("const input=document.querySelector('#compact .audio-player__seek');input.value='4';input.dispatchEvent(new Event('input',{bubbles:true}))")
    assert touch.evaluate('writes.length===2 && writes[1].value===4 && player.state.currentTime===4 && plays===0')
    touch.evaluate('views.forEach(v=>v.destroy());player.destroy()')
    print('PASS: real scrubbing writes, pause/resume, cancel, shared preview, styled progress, centerlines, spacing, 320px reflow, touch tap and keyboard focus')
    browser.close()
