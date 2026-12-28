"""Independent native audio diagnostic. Never changes integration test results.

Compare PCM sample rate, channels, duration, transport, preload mode,
DOM attachment and explicit load without importing the library or
replacing any native media properties.
"""
import base64
import io
import json
import math
import struct
import wave
from playwright.sync_api import TimeoutError as PlaywrightTimeoutError, sync_playwright
from launch import launch_browser
from media_server import serve_wav


def fixture(rate, channels, seconds, signal):
    result = io.BytesIO()
    if signal:
        # Exactly one periodic second, interleaved signed 16-bit samples.
        block = bytearray()
        for i in range(rate):
            for channel in range(channels):
                block.extend(struct.pack('<h', round(12000 * math.sin(2 * math.pi * (220 + channel * 110) * i / rate))))
        data = bytes(block) * seconds
    else:
        data = bytes(rate * channels * seconds * 2)
    with wave.open(result, 'wb') as audio:
        audio.setnchannels(channels)
        audio.setsampwidth(2)
        audio.setframerate(rate)
        audio.writeframes(data)
    return result.getvalue()


cases = [
    (8000, 1, 2, False),
    (8000, 1, 10, False),
    (8000, 1, 30, False),
    (16000, 1, 12, True),
    (44100, 2, 10, True),
    (48000, 2, 10, True),
]

with sync_playwright() as playwright:
    browser = launch_browser(playwright)
    for rate, channels, seconds, signal in cases:
        data = fixture(rate, channels, seconds, signal)
        # Keep the existing format matrix intact. For the failing 10-second
        # HTTP fixture and 12-second demo-like fixture, also vary the native
        # resource-selection mechanism and attachment independently.
        configurations = [(transport,preload,False,True,0)
                          for transport,preload in (('http','metadata'),('blob','metadata'),('http','auto'),('blob','auto'))]
        if (rate,channels,seconds) in ((8000,1,10),(16000,1,12)):
            configurations += [(transport,'metadata',attached,explicit_load,trial)
                               for transport in ('http','blob')
                               for attached,explicit_load in ((False,False),(True,False),(True,True))
                               for trial in (1,2)]
        with serve_wav(data) as base:
            for transport, preload, attached, explicit_load, trial in configurations:
                page = browser.new_page()
                try:
                    page.goto(base + '/', timeout=10000)
                    page.set_content('<button id="play">Play</button>')
                    page.evaluate("""({data,transport,preload,attached,explicitLoad})=>{
                      const media=document.createElement('audio');
                      if(attached)document.body.append(media);
                      window.media=media;window.trace=[];window.rejected=null;
                      window.snapshot=()=>({duration:media.duration,time:media.currentTime,
                        readyState:media.readyState,networkState:media.networkState,
                        paused:media.paused,ended:media.ended,seeking:media.seeking,
                        error:media.error?{code:media.error.code,message:media.error.message}:null,
                        seekable:media.readyState===0?null:Array.from({length:media.seekable.length},(_,i)=>[media.seekable.start(i),media.seekable.end(i)])});
                      for(const event of ['loadstart','loadedmetadata','durationchange','canplay','playing','pause','seeking','seeked','ended','error']){
                        media.addEventListener(event,()=>{if(trace.length<32)trace.push({event,...snapshot()});});
                      }
                      const src=transport==='http'?new URL('/voice.wav',location.href).href:
                        URL.createObjectURL(new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{type:'audio/wav'}));
                      media.preload=preload;media.src=src;if(explicitLoad)media.load();
                      document.querySelector('#play').onclick=()=>media.play().catch(e=>{window.rejected={name:e.name,message:e.message};});
                      window.cleanup=()=>{media.pause();media.removeAttribute('src');media.load();media.remove();if(transport==='blob')URL.revokeObjectURL(src);};
                    }""", {'data':base64.b64encode(data).decode() if transport=='blob' else '', 'transport':transport,'preload':preload,
                           'attached':attached,'explicitLoad':explicit_load})
                    full = """seconds=>Number.isFinite(media.duration)&&Math.abs(media.duration-seconds)<.05&&
                      media.seekable.length===1&&media.seekable.start(0)<=.05&&media.seekable.end(0)>=seconds-.05"""
                    try:
                        page.wait_for_function(full, arg=seconds, timeout=2500)
                        initial_ok=True
                    except PlaywrightTimeoutError:
                        initial_ok=False
                    initial=page.evaluate('snapshot()')
                    page.click('#play')
                    try:
                        page.wait_for_function("!media.paused && media.currentTime>.1",timeout=2500)
                        played=True
                    except PlaywrightTimeoutError:
                        played=False
                    after_play=page.evaluate('snapshot()')
                    seek_ok=False
                    if played:
                        page.evaluate('media.pause()')
                        if page.evaluate(full,seconds):
                            target=seconds*.6
                            page.evaluate('target=>{media.currentTime=target;}',target)
                            try:
                                page.wait_for_function("target=>!media.seeking&&!media.error&&Math.abs(media.currentTime-target)<.1",arg=target,timeout=2500)
                                seek_ok=True
                            except PlaywrightTimeoutError:
                                pass
                    print(json.dumps({'rate':rate,'channels':channels,'seconds':seconds,'signal':signal,
                        'transport':transport,'preload':preload,'attached':attached,'explicit_load':explicit_load,'trial':trial,
                        'initial_ok':initial_ok,'played':played,
                        'seek_ok':seek_ok,'initial':initial,'after_play':after_play,
                        **page.evaluate('({final:snapshot(),trace,rejected})')}),flush=True)
                    page.evaluate('cleanup()')
                finally:
                    page.close()
    browser.close()
