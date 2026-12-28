"""Native WebKit document/bootstrap and HTTP protocol diagnostic.

No library import, overrides of HTMLMediaElement, or changes to required
integration checks. Compare identical encoded bytes and media setup while
varying the surrounding document and HTTP fixture protocol.
"""
import base64
import io
import json
import wave

from playwright.sync_api import TimeoutError as PlaywrightTimeoutError, sync_playwright
from launch import launch_browser
from media_server import serve_audio

HTML = '<!doctype html><meta charset="utf-8"><title>Native media probe</title><button id="play">Play</button>'
BOOT = r'''({transport,bytes})=>{
  const media=document.createElement('audio');
  const src=transport==='http'?new URL('/voice.wav',location.href).href:
    URL.createObjectURL(new Blob([Uint8Array.from(atob(bytes),c=>c.charCodeAt(0))],{type:'audio/wav'}));
  const trace=[];
  const snapshot=()=>({duration:Number.isFinite(media.duration)?media.duration:null,
    time:media.currentTime,paused:media.paused,ended:media.ended,
    readyState:media.readyState,networkState:media.networkState,
    seekable:media.readyState===0?null:Array.from({length:media.seekable.length},(_,i)=>[media.seekable.start(i),media.seekable.end(i)]),
    error:media.error?{code:media.error.code,message:media.error.message}:null});
  window.media=media;window.snapshot=snapshot;window.trace=trace;window.rejected=null;
  for(const name of ['loadstart','loadedmetadata','durationchange','canplay','playing','pause','seeking','seeked','ended','error']){
    media.addEventListener(name,()=>{if(trace.length<32)trace.push({event:name,...snapshot()});});
  }
  media.preload='metadata';media.src=src;media.load();
  document.querySelector('#play').addEventListener('click',()=>{void media.play().catch(e=>{rejected=e.name;});});
  window.cleanup=()=>{media.pause();media.removeAttribute('src');media.load();if(transport==='blob')URL.revokeObjectURL(src);};
}'''
FULL = """seconds=>Number.isFinite(media.duration)&&Math.abs(media.duration-seconds)<.05&&
  media.seekable.length===1&&media.seekable.start(0)<=.05&&media.seekable.end(0)>=seconds-.05"""


def wait(page, expression, arg=None):
    try:
        page.wait_for_function(expression, arg=arg, timeout=2500)
        return True
    except PlaywrightTimeoutError:
        return False


def fixture(seconds):
    output = io.BytesIO()
    with wave.open(output, 'wb') as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(8000)
        audio.writeframes(bytes(8000 * seconds * 2))
    return output.getvalue()


def run(browser, seconds, encoded, base, protocol, document, transport, requests):
    page = browser.new_page()
    offset = len(requests)
    try:
        if document == 'blank':
            page.set_content(HTML)
        else:
            page.goto(base + '/', timeout=10000)
            if document == 'rewrite':
                page.set_content(HTML)
            elif document == 'dom':
                page.evaluate("""()=>{document.body.replaceChildren();const button=document.createElement('button');
                                 button.id='play';button.textContent='Play';document.body.append(button);}""")
        page.evaluate(BOOT, {'transport':transport, 'bytes':base64.b64encode(encoded).decode() if transport=='blob' else ''})
        initial_ok = wait(page, FULL, seconds)
        initial = page.evaluate('snapshot()')
        page.click('#play')
        played = wait(page, '!media.paused && media.currentTime>.1')
        playing = page.evaluate('snapshot()')
        seek_ok = False
        if played:
            page.evaluate('media.pause()')
            if page.evaluate(FULL, seconds):
                target = seconds*.6
                page.evaluate('target=>{media.currentTime=target;}', target)
                seek_ok = wait(page, 'target=>!media.seeking&&!media.error&&Math.abs(media.currentTime-target)<.1', target)
        result = {'seconds':seconds, 'protocol':protocol, 'document':document, 'transport':transport,
                  'initial_ok':initial_ok, 'played':played, 'seek_ok':seek_ok, 'initial':initial,
                  'playing':playing, **page.evaluate('({final:snapshot(),trace,rejected,origin:location.origin})'),
                  'requests':requests[offset:]}
        print(json.dumps(result), flush=True)
        page.evaluate('cleanup()')
        return initial_ok and played and seek_ok
    finally:
        page.close()


with sync_playwright() as playwright:
    browser = launch_browser(playwright)
    try:
        outcomes = []
        print(json.dumps({'probe':'native document and HTTP bootstrap','browser':browser.version}), flush=True)
        for seconds in (2, 10):
            encoded = fixture(seconds)
            requests = []
            with serve_audio(encoded, 'audio/wav', ('/voice.wav',), document_body=HTML.encode(), requests=requests) as base:
                outcomes.append((seconds, 'HTTP/1.0', 'blank', 'blob', run(browser, seconds, encoded, base, 'HTTP/1.0', 'blank', 'blob', requests)))
                for document in ('navigated', 'rewrite', 'dom'):
                    for transport in ('http', 'blob'):
                        outcomes.append((seconds, 'HTTP/1.0', document, transport, run(browser, seconds, encoded, base, 'HTTP/1.0', document, transport, requests)))
            with serve_audio(encoded, 'audio/wav', ('/voice.wav',), document_body=HTML.encode(),
                             http_version='HTTP/1.1', requests=requests) as base:
                for document in ('navigated', 'rewrite'):
                    outcomes.append((seconds, 'HTTP/1.1', document, 'http', run(browser, seconds, encoded, base, 'HTTP/1.1', document, 'http', requests)))
        print(json.dumps({'probe':'document summary','passed':[row for row in outcomes if row[-1]],
                          'failed':[row for row in outcomes if not row[-1]]}), flush=True)
    finally:
        browser.close()
