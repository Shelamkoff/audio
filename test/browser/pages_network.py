"""Serve the generated Pages artifact and exercise real HTTP media and CORS."""
import io
import re
import threading
import wave
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from playwright.sync_api import sync_playwright
from launch import launch_browser

root = Path(__file__).resolve().parents[2]
assert (root / '_site' / 'index.html').is_file(), 'Run npm run build:pages first'
fixture = io.BytesIO()
with wave.open(fixture, 'wb') as audio:
    audio.setnchannels(1); audio.setsampwidth(2); audio.setframerate(16000)
    audio.writeframes((8192).to_bytes(2, 'little', signed=True) * 16000 * 4)
encoded = fixture.getvalue()


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def send_head(self):
        if self.path not in ('/voice.wav', '/cors.wav'):
            return super().send_head()
        size = len(encoded)
        start, end = 0, size - 1
        requested = self.headers.get('Range')
        if requested:
            match = re.fullmatch(r'bytes=(\d*)-(\d*)', requested)
            if not match or not any(match.groups()):
                self.send_error(416); return None
            left, right = match.groups()
            if left:
                start = int(left); end = min(end, int(right)) if right else end
            else:
                start = max(0, size - int(right))
            if not 0 <= start <= end < size:
                self.send_response(416); self.send_header('Content-Range', f'bytes */{size}'); self.end_headers(); return None
        self.send_response(206 if requested else 200)
        self.send_header('Content-Type', 'audio/wav')
        self.send_header('Content-Length', str(end - start + 1))
        self.send_header('Accept-Ranges', 'bytes')
        if requested:
            self.send_header('Content-Range', f'bytes {start}-{end}/{size}')
        if self.path == '/cors.wav':
            self.send_header('Access-Control-Allow-Origin', '*')
        self.end_headers()
        return io.BytesIO(encoded[start:end + 1])


def start_server():
    server = ThreadingHTTPServer(('127.0.0.1', 0), partial(Handler, directory=root / '_site'))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, thread, f'http://127.0.0.1:{server.server_port}'


first, first_thread, base = start_server()
second, second_thread, other = start_server()
try:
    with sync_playwright() as playwright:
        browser = launch_browser(playwright)
        try:
            page = browser.new_page()
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.goto(base + '/', timeout=10000)
            page.wait_for_function("document.querySelector('#compact [data-timeline=waveform]')")
            result = page.evaluate('''async (other)=>{
              const {loadAudioWaveform,createAudioPlayer,Playlist}=await import('./src/index.js');
              const same=await loadAudioWaveform('/voice.wav',{bins:4});
              const cross=await loadAudioWaveform(other+'/cors.wav',{bins:4});
              window.httpPlayer=createAudioPlayer({playlist:new Playlist([{id:'http',src:'/voice.wav'}])});
              const go=document.createElement('button');go.id='http-play';go.textContent='Play HTTP';
              go.addEventListener('click',()=>{
                window.httpPlay=httpPlayer.play().then(
                  ()=>({ok:true}),
                  error=>({ok:false,name:error.name,message:error.message})
                );
              });document.body.append(go);
              return {same,cross};
            }''', other)
            # Keep the deliberately denied CORS request in a separate phase.
            # WebKit can also report its caught network rejection as a page
            # error. Only that exact URL and access-control diagnostic count
            # as expected; never suppress unrelated page errors.
            denied = page.evaluate('''async (other)=>{
              const {loadAudioWaveform}=await import('./src/index.js');
              try {await loadAudioWaveform(other+'/voice.wav');return false;}
              catch(error){return error.name==='TypeError';}
            }''', other)
            assert denied
            page.evaluate('()=>new Promise(resolve=>requestAnimationFrame(resolve))')
            expected_path = other.split('://', 1)[1] + '/voice.wav'
            expected = [error for error in errors if expected_path in error and
                        'due to access control checks' in error]
            assert len(expected)<=1, errors
            errors[:] = [error for error in errors if error not in expected]
            assert not errors, errors
            for peaks in (result['same'], result['cross']):
                assert len(peaks)==4 and all(abs(v-.25)<.001 for v in peaks), result
            page.wait_for_function("httpPlayer.state.status==='ready' && httpPlayer.state.seekable.length>0")
            page.locator('#http-play').click()
            # Native playing can precede fulfillment of the play promise.
            # Pausing while playPending is true intentionally rejects the
            # pending command, and is not a network or decoder failure.
            play_result = page.evaluate('window.httpPlay')
            assert play_result == {'ok':True}, play_result
            page.wait_for_function("httpPlayer.state.status==='playing' && !httpPlayer.state.playPending && httpPlayer.state.currentTime>.05")
            page.evaluate('httpPlayer.pause();httpPlayer.seek(2)')
            page.wait_for_function("!httpPlayer.state.seeking && Math.abs(httpPlayer.state.currentTime-2)<.3 && !httpPlayer.state.error")
            assert page.evaluate("httpPlayer.state.status==='paused' && !httpPlayer.state.playPending")
            page.evaluate('httpPlayer.destroy()')
            page.goto(base + '/demo/')
            page.wait_for_function("document.querySelector('#compact [data-timeline=waveform]')")
            page.evaluate("""()=>{window.demoDecoderCalls=0;window.OfflineAudioContext=class{constructor(){demoDecoderCalls++;throw Error('Local waveform must use strict PCM');}};}""")
            page.locator('#files').set_input_files({'name':'local.wav','mimeType':'audio/wav','buffer':encoded})
            page.wait_for_function("document.querySelector('#compact .audio-player__title').textContent==='local.wav' && document.querySelectorAll('#compact .audio-player__waveform > svg rect').length===80 && document.querySelector('#compact [data-timeline=waveform]')")
            assert page.evaluate('demoDecoderCalls===0')
            assert not errors, errors
            print('PASS: Pages root and /demo/, real HTTP playback/seek, same-origin analysis and CORS')
        finally:
            browser.close()
finally:
    for server, thread in ((first, first_thread), (second, second_thread)):
        server.shutdown(); server.server_close(); thread.join()
