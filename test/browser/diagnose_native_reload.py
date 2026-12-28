"""Native media diagnostic, independent of the audio library.

Run after a WebKit view failure to distinguish native resource reload
behaviour from controller state. This is diagnostic only: a passing probe
cannot override a failed library integration check.
"""
import base64
import io
import json
import os
import wave

from playwright.sync_api import TimeoutError as PlaywrightTimeoutError, sync_playwright
from launch import launch_browser
from media_server import serve_wav

fixture = io.BytesIO()
with wave.open(fixture, 'wb') as audio:
    audio.setnchannels(1)
    audio.setsampwidth(2)
    audio.setframerate(8000)
    audio.writeframes(bytes(8000 * 2 * 10))

wav = base64.b64encode(fixture.getvalue()).decode()

with serve_wav(fixture.getvalue()) as base, sync_playwright() as playwright:
    browser = launch_browser(playwright)
    modes = ('same-url-reassign', 'same-url-load', 'different-url', 'same-url-seek')
    # The legacy playbin switch affects regular HTTP playback, not Blob URLs.
    transports = ('http',) if os.environ.get('AUDIO_NATIVE_HTTP_ONLY') == '1' else ('http', 'blob')
    print(json.dumps({'browser': browser.version, 'browser_mode': os.environ.get('AUDIO_BROWSER_MODE', 'headless'),
                      'playbin2_override': os.environ.get('WEBKIT_GST_USE_PLAYBIN2', 'unset'),
                      'transports': transports}), flush=True)
    for transport, mode in ((transport, mode) for transport in transports for mode in modes):
        page = browser.new_page()
        page.goto(base + '/', timeout=10000)
        page.set_content('<button id="start">Play</button><button id="next">Next</button>')
        page.evaluate("""({wav,mode,transport}) => {
          const blob=new Blob([Uint8Array.from(atob(wav),c=>c.charCodeAt(0))],{type:'audio/wav'});
          const urls=transport==='http' ? ['/voice.wav','/second.wav'].map(path=>new URL(path,location.href).href) : [URL.createObjectURL(blob),URL.createObjectURL(blob)];
          const media=document.createElement('audio');
          window.media=media;window.events=[];window.errors=[];
          window.snapshot=()=>({time:media.currentTime,duration:media.duration,
            paused:media.paused,ended:media.ended,seeking:media.seeking,
            readyState:media.readyState,networkState:media.networkState,
            error:media.error?{code:media.error.code,message:media.error.message}:null,
            seekable:media.readyState===0?null:Array.from({length:media.seekable.length},(_,i)=>[media.seekable.start(i),media.seekable.end(i)]),
            buffered:Array.from({length:media.buffered.length},(_,i)=>[media.buffered.start(i),media.buffered.end(i)])});
          for(const name of ['loadstart','loadedmetadata','durationchange','canplay','playing',
            'seeking','seeked','waiting','pause','ended','error','emptied']){
            media.addEventListener(name,()=>{if(events.length<80)events.push({event:name,...snapshot()});});
          }
          const play=()=>media.play().catch(e=>errors.push({name:e.name,message:e.message}));
          media.preload='metadata';media.src=urls[0];media.load();
          document.querySelector('#start').onclick=play;
          document.querySelector('#next').onclick=()=>{
            media.pause();
            if(mode==='same-url-seek')media.currentTime=0;
            else{
              if(mode==='same-url-reassign')media.src=urls[0];
              if(mode==='different-url')media.src=urls[1];
              media.load();
            }
            play();
          };
          window.cleanup=()=>{media.pause();media.removeAttribute('src');media.load();if(transport==='blob')urls.forEach(url=>URL.revokeObjectURL(url));};
        }""", {'wav':wav,'mode':mode,'transport':transport})
        stage = 'initial metadata'
        before = None
        initial = None
        try:
            page.wait_for_function('media.readyState>=1 || media.error',timeout=5000)
            initial = page.evaluate('snapshot()')
            stage = 'initial playback'
            page.click('#start')
            page.wait_for_function('!media.paused && media.currentTime>.4',timeout=5000)
            before = page.evaluate('snapshot()')
            stage = 'transition'
            page.click('#next')
            page.wait_for_function("""!media.paused && Math.abs(media.duration-10)<.1 &&
              media.currentTime>.1 && media.currentTime<5 && media.seekable.length===1 &&
              media.seekable.start(0)<=.1 && media.seekable.end(0)>=7""",timeout=5000)
            outcome = 'expected native metadata and playback'
        except PlaywrightTimeoutError:
            outcome = f'timed out during {stage}'
        finally:
            result = page.evaluate('({after:snapshot(),events,errors})')
            print(json.dumps({'transport':transport,'mode':mode,'outcome':outcome,'initial':initial,'before':before,**result}),flush=True)
            page.evaluate('cleanup()')
            page.close()
    browser.close()
