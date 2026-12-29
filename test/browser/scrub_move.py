"""Trusted mouse gestures against two shared views and a silent PCM track."""
import base64
import io
import os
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
    audio.writeframes(bytes(8000 * 2 * 30))

with sync_playwright() as playwright:
    browser = launch_browser(playwright)
    page = browser.new_page(viewport={'width': 800, 'height': 850})
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.set_content('<main id="first"></main><main id="second"></main>')
    page.add_style_tag(content=(root / 'src' / 'styles.css').read_text())
    page.evaluate(r'''async ({files, wav})=>{
      const urls={};
      for(const [name,source] of Object.entries(files)){
        const linked=source.replace(/(from ['"])\.\/(.*?)['"]/g,(_,prefix,dependency)=>prefix+urls[dependency]+"'");
        urls[name]=URL.createObjectURL(new Blob([linked],{type:'text/javascript'}));
      }
      const {Playlist,createAudioPlayer}=await import(urls['index.js']);
      const {mountAudioPlayer}=await import(urls['view.js']);
      for(const url of Object.values(urls))URL.revokeObjectURL(url);
      const src=URL.createObjectURL(new Blob([Uint8Array.from(atob(wav),c=>c.charCodeAt(0))],{type:'audio/wav'}));
      const time=Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,'currentTime');
      window.writes=[];
      Object.defineProperty(HTMLMediaElement.prototype,'currentTime',{...time,set(value){
        writes.push(value);return time.set.call(this,value);
      }});
      window.player=createAudioPlayer({playlist:new Playlist([{id:'silent',src,title:'Silence',waveform:[0,0]}])});
      window.reset=([layout,timeline])=>{
        window.views?.forEach(view=>view.destroy());
        window.views=[
          mountAudioPlayer(document.querySelector('#first'),player,{layout,timeline}),
          mountAudioPlayer(document.querySelector('#second'),player,{layout:'standard',timeline:timeline==='progress'?'waveform':'progress'})
        ];
        window.consume=null;window.observed=[];
      };
      for(const type of ['pointermove','pointerup'])document.addEventListener(type,event=>{
        if(!event.composedPath().some(node=>node instanceof HTMLElement && node.matches('.audio-player__seek-area')))return;
        if(consume===type || (consume==='released-primary' && type==='pointermove' && (event.buttons&1)===0))event.preventDefault();
        observed.push({type, trusted:event.isTrusted, prevented:event.defaultPrevented, buttons:event.buttons});
      },true);
      // Preserve the focused slider during a native secondary press so
      // blur does not cancel the scrub before the primary chord release.
      document.addEventListener('mousedown',event=>{if(event.button===1)event.preventDefault();},true);
      document.addEventListener('contextmenu',event=>event.preventDefault());
      window.dispose=()=>{views.forEach(view=>view.destroy());player.destroy();URL.revokeObjectURL(src)};
    }''', {'files': files, 'wav': base64.b64encode(fixture.getvalue()).decode()})
    page.wait_for_function("player.state.status==='ready'")

    def snapshot():
        return page.evaluate("""() => ({
          preview:player.state.scrubTime,
          values:[...document.querySelectorAll('.audio-player__seek')].map(e=>[e.value,e.getAttribute('aria-valuetext')]),
          writes:writes.length
        })""")

    for layout in ['compact', 'standard', 'playlist']:
        for timeline in ['progress', 'waveform']:
            page.evaluate('reset', [layout,timeline])
            page.wait_for_function("document.querySelector('#first .audio-player__seek').disabled===false")
            area=page.locator('#first .audio-player__seek-area')
            assert area.get_attribute('data-timeline')==timeline
            rail=area.locator('.audio-player__waveform' if timeline=='waveform' else '.audio-player__progress-rail')
            area.scroll_into_view_if_needed()
            box=rail.bounding_box()
            y=box['y']+box['height']/2
            def move(fraction):
                page.mouse.move(box['x']+box['width']*fraction,y)
            page.evaluate('writes.length=0;observed.length=0')
            move(.2)
            page.mouse.down()
            first=snapshot()
            assert abs(first['preview']-6)<.2 and first['writes']==0, first
            page.evaluate("consume='pointermove';observed.length=0")
            move(.5)
            assert page.evaluate("observed.some(e=>e.type==='pointermove'&&e.trusted&&e.prevented&&(e.buttons&1)!==0)")
            assert snapshot()==first, (layout,timeline,snapshot(),first)
            page.evaluate('consume=null;observed.length=0')
            move(.65)
            accepted=snapshot()
            assert abs(accepted['preview']-19.5)<.2 and accepted['writes']==0, accepted
            assert all(abs(float(v[0])-accepted['preview'])<.02 for v in accepted['values'])
            # Even a consumed pointerup owns finalization of an established gesture.
            page.evaluate("consume='pointermove'")
            move(.75)
            assert snapshot()==accepted
            page.evaluate("consume='pointerup';observed.length=0")
            page.mouse.up()
            assert page.evaluate("observed.some(e=>e.type==='pointerup'&&e.trusted&&e.prevented)")
            page.wait_for_function("player.state.scrubTime===null && !player.state.seeking")
            assert page.evaluate("writes.length===1 && Math.abs(writes[0]-22.5)<.2"), page.evaluate('writes')
            assert area.get_attribute('data-dragging') is None
            # A consumed move does not block explicit cancellation by Escape.
            page.evaluate("consume=null;writes.length=0")
            move(.2)
            page.mouse.down()
            page.evaluate("consume='pointermove'")
            move(.5)
            page.keyboard.press('Escape')
            page.mouse.up()
            assert page.evaluate('writes.length===0 && player.state.scrubTime===null')
            assert area.get_attribute('data-dragging') is None
            print(f'PASS: {layout}/{timeline} consumed movement, accepted movement, release and cancel')

    # Primary button release while the secondary stays pressed is a
    # pointermove, not pointerup. Detect the real event before asserting
    # behavior; other engines may not expose the chord via Playwright.
    page.evaluate("consume=null;writes.length=0;observed.length=0")
    move(.2)
    page.mouse.down()
    assert snapshot()['preview'] is not None, 'primary scrub did not start'
    page.evaluate("consume='pointermove'")
    page.mouse.down(button='middle')
    if os.environ.get('AUDIO_BROWSER','chromium')=='chromium':
        assert snapshot()['preview'] is not None, 'secondary press canceled before primary release'
    active_chord=snapshot()['preview'] is not None
    page.evaluate("consume='released-primary';observed.length=0")
    page.mouse.up(button='left')
    chord=page.evaluate("observed.some(e=>e.type==='pointermove' && e.trusted && e.prevented && e.buttons===4)")
    if os.environ.get('AUDIO_BROWSER','chromium')=='chromium':
        assert chord, page.evaluate('observed')
    if chord and active_chord:
        assert page.evaluate('writes.length===0 && player.state.scrubTime===null')
        assert area.get_attribute('data-dragging') is None
        move(.8)
        page.mouse.up(button='middle')
        assert page.evaluate('writes.length===0 && player.state.scrubTime===null')
        print('PASS: consumed real primary chord release cancels before preview')
    else:
        page.mouse.up(button='middle')
        print('No active chord transition qualified on this engine; trusted consumed movement/release/cancel verified.')
    page.evaluate('dispose()')
    assert not errors, errors
    browser.close()
