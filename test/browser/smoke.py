"""Offline real-media smoke tests; install Python playwright and Chromium first."""
import base64
import io
import os
from pathlib import Path
import wave

from playwright.sync_api import TimeoutError as PlaywrightTimeoutError, sync_playwright
from launch import launch_browser

root = Path(__file__).resolve().parents[2]
files = {name: (root / 'src' / name).read_text() for name in (
    'waveform.js', 'playlist.js', 'playback-order.js', 'player.js', 'waveform-loader.js', 'index.js'
)}
fixture = io.BytesIO()
with wave.open(fixture, 'wb') as audio:
    audio.setnchannels(1)
    audio.setsampwidth(2)
    audio.setframerate(8000)
    audio.writeframes(bytes(8000 * 2 * 2))

with sync_playwright() as playwright:
    browser = launch_browser(playwright)
    page = browser.new_page()
    page_errors = []
    page.on('pageerror', lambda error: page_errors.append(str(error)))
    page.set_content('<button id="go">Play</button>')
    page.evaluate(r'''async ({files, wav}) => {
      const nativeLoad=HTMLMediaElement.prototype.load;
      window.loads=0;
      HTMLMediaElement.prototype.load=function(){loads++;return nativeLoad.call(this);};
      const nativePlay=HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play=function(){window.lastPlayedMedia=this;return nativePlay.call(this);};
      const urls = {};
      for (const [name, source] of Object.entries(files)) {
        const linked = source.replace(/(from ['"])\.\/(.*?)['"]/g, (_, prefix, dependency) => prefix + urls[dependency] + "'");
        urls[name] = URL.createObjectURL(new Blob([linked], {type:'text/javascript'}));
      }
      const {Playlist, createAudioPlayer} = await import(urls['index.js']);
      const blob = new Blob([Uint8Array.from(atob(wav), c => c.charCodeAt(0))], {type:'audio/wav'});
      window.a = URL.createObjectURL(blob);
      window.b = URL.createObjectURL(blob);
      window.P = Playlist;
      window.create = createAudioPlayer;
      window.player = createAudioPlayer({playlist:new Playlist([{id:'a',src:a},{id:'b',src:b}])});
      window.errors = [];
      document.querySelector('#go').onclick = () => player.play().catch(e => errors.push({name:e.name,message:e.message}));
    }''', {'files': files, 'wav': base64.b64encode(fixture.getvalue()).decode()})
    page.wait_for_function("window.player?.state.status === 'ready'", timeout=5000)
    assert page.evaluate('player.state.duration === 2')
    page.click('#go')
    try:
        page.wait_for_function("player.state.status === 'playing' && !player.state.playPending", timeout=5000)
    except PlaywrightTimeoutError as error:
        diagnostics = page.evaluate('''() => {
          const {status,playPending,error,currentTime,duration}=player.state;
          const media=window.lastPlayedMedia;
          return {status,playPending,error,currentTime,duration,errors:window.errors,
            media:media ? {paused:media.paused,readyState:media.readyState,networkState:media.networkState,
              currentTime:media.currentTime,error:media.error ? {code:media.error.code,message:media.error.message}:null}:null};
        }''')
        raise AssertionError(f'Native playback did not start: {diagnostics}; page errors: {page_errors}') from error
    page.evaluate("player.setPlaylist(player.state.playlist.withUpdatedTrack({id:'a',src:a,title:'Updated'}))")
    assert page.evaluate("player.state.currentTrack.title==='Updated' && player.state.status==='playing'")
    page.wait_for_function("player.state.currentTrack.id==='b' && player.state.status==='playing'", timeout=8000)
    page.wait_for_function("player.state.status==='ended'", timeout=8000)
    page.evaluate("player.select('a'); player.setRepeat('one')")
    page.wait_for_function("player.state.status==='ready'", timeout=5000)
    page.evaluate('window.beforeRepeatLoads=loads')
    page.click('#go')
    page.wait_for_function("player.state.status==='playing' && player.state.currentTime > .4", timeout=5000)
    page.wait_for_function("player.state.status==='playing' && player.state.currentTime < .3", timeout=8000)
    assert page.evaluate('loads===beforeRepeatLoads'), page.evaluate('[loads,beforeRepeatLoads]')
    assert page.evaluate('player.state.duration===2')
    page.evaluate('player.pause()')
    assert page.evaluate("player.state.status==='paused'")
    page.evaluate('player.seek(.5)')
    assert abs(page.evaluate('player.state.currentTime') - .5) < .2
    page.evaluate("window.second=create({playlist:new P([{id:'b',src:b}])});player.destroy()")
    page.wait_for_function("second.state.status==='ready'", timeout=5000)
    assert page.evaluate("player.state.status==='destroyed' && second.state.currentTrack.id==='b'")
    assert page.evaluate('errors.length===0'), page.evaluate('errors')
    assert not page_errors, page_errors
    page.evaluate('second.destroy(); URL.revokeObjectURL(a); URL.revokeObjectURL(b)')
    print('PASS: real media metadata, gesture play, retained track, auto advance, final end, repeat, seek, destroy and isolation')
    browser.close()
