"""Offline native playback/seek checks for advertised codec support.

No external recordings. An unsupported canPlayType result is reported;
advertised support followed by a playback or seek failure is an error.
"""
import base64
import math
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import wave

from playwright.sync_api import sync_playwright
from launch import launch_browser
from media_server import serve_audio

ROOT = Path(__file__).resolve().parents[2]
FILES = {name: (ROOT / 'src' / name).read_text() for name in (
    'waveform.js', 'playlist.js', 'playback-order.js', 'player.js',
    'waveform-loader.js', 'index.js'
)}
DURATION = 4
RATE = 44100
FORMATS = (
    ('wav', 'audio/wav', 'audio/wav', None),
    ('mp3', 'audio/mpeg', 'audio/mpeg', ['-c:a', 'libmp3lame', '-b:a', '128k']),
    ('m4a', 'audio/mp4', 'audio/mp4; codecs="mp4a.40.2"', ['-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart']),
    # Keep page granularity finer than the 200 ms seek tolerance.
    ('ogg', 'audio/ogg', 'audio/ogg; codecs="opus"', ['-c:a', 'libopus', '-b:a', '96k', '-page_duration', '100000']),
    ('flac', 'audio/flac', 'audio/flac', ['-c:a', 'flac']),
)
BOOT = r'''async ({files, bytes, mime, transport, path})=>{
  const urls={};
  for(const [name,source] of Object.entries(files)){
    const linked=source.replace(/(from ['"])\.\/(.*?)['"]/g,(_,prefix,dep)=>prefix+urls[dep]+"'");
    urls[name]=URL.createObjectURL(new Blob([linked],{type:'text/javascript'}));
  }
  const {Playlist,createAudioPlayer,loadAudioWaveform}=await import(urls['index.js']);
  for(const url of Object.values(urls))URL.revokeObjectURL(url);
  const src=transport==='blob'?URL.createObjectURL(new Blob([Uint8Array.from(atob(bytes),c=>c.charCodeAt(0))],{type:mime})):new URL(path,location.href).href;
  window.fixtureSource=src;window.fixtureIsBlob=transport==='blob';
  // This matrix requires a seekable four-second timeline before play.
  // Ogg duration depends on the final granule, beyond a metadata-only read.
  window.player=createAudioPlayer({preload:'auto',playlist:new Playlist([{id:'fixture',src}])});
  window.loadAudioWaveform=loadAudioWaveform;
  window.playError=null;
  const button=document.createElement('button');button.id='play';button.textContent='Play';
  button.addEventListener('click',()=>{void player.play().catch(e=>{playError=e.name;});});
  document.body.append(button);
}'''


def encode_fixtures(directory):
    ffmpeg = shutil.which('ffmpeg')
    assert ffmpeg, 'FFmpeg is required for the generated format matrix'
    wav = directory / 'fixture.wav'
    pcm = bytearray(DURATION * RATE * 4)
    for i in range(DURATION * RATE):
        struct.pack_into('<hh', pcm, i * 4,
                         round(10000 * math.sin(2 * math.pi * 220 * i / RATE)),
                         round(7000 * math.sin(2 * math.pi * 440 * i / RATE)))
    with wave.open(str(wav), 'wb') as audio:
        audio.setnchannels(2)
        audio.setsampwidth(2)
        audio.setframerate(RATE)
        audio.writeframes(pcm)
    result = {}
    for extension, _, _, encoder in FORMATS:
        target = directory / ('fixture.' + extension)
        if encoder:
            subprocess.run([ffmpeg, '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
                            '-i', str(wav), '-map_metadata', '-1', *encoder, str(target)],
                           check=True, timeout=30)
        result[extension] = target.read_bytes()
    return result


def verify(page, encoded, mime, transport, path, extension):
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.evaluate(BOOT, {'files': FILES, 'bytes': base64.b64encode(encoded).decode() if transport == 'blob' else '',
                         'mime': mime, 'transport': transport, 'path': path})
    page.wait_for_function(
        """player.state.duration!==null && Math.abs(player.state.duration-4)<.25 &&
           player.state.seekable.some(r=>r.start<=2 && r.end>=3)""", timeout=8000)
    if extension == 'wav':
        peaks = page.evaluate("loadAudioWaveform(fixtureSource,{mode:'pcm-wav',bins:4})")
        assert len(peaks) == 4 and all(.29 < peak < .32 for peak in peaks), peaks
    page.click('#play')
    page.wait_for_function("player.state.status==='playing'&&!player.state.playPending&&player.state.currentTime>.1", timeout=8000)
    page.evaluate("""async()=>{player.pause();const session=player.beginScrub();session.preview(2.5);
                       await session.commit();}""")
    page.wait_for_function("!player.state.seeking && Math.abs(player.state.currentTime-2.5)<.2", timeout=8000)
    assert page.evaluate("player.state.status==='paused'&&player.state.scrubTime===null"), page.evaluate("player.state.status")
    page.click('#play')
    page.wait_for_function("player.state.status==='playing'&&!player.state.playPending&&player.state.currentTime>2.65", timeout=8000)
    assert page.evaluate('playError===null'), page.evaluate('playError')
    assert not errors, errors
    page.evaluate("player.destroy();if(fixtureIsBlob)URL.revokeObjectURL(fixtureSource)")
    assert page.evaluate("player.state.status==='destroyed'")


with tempfile.TemporaryDirectory() as temp:
    fixtures = encode_fixtures(Path(temp))
    with sync_playwright() as playwright:
        browser = launch_browser(playwright)
        failures, passed, unsupported = [], 0, []
        try:
            for extension, mime, probe, _ in FORMATS:
                encoded = fixtures[extension]
                path = '/fixture.' + extension
                with serve_audio(encoded, mime, (path,)) as base:
                    for transport in ('blob', 'http'):
                        page = browser.new_page()
                        try:
                            page.goto(base)
                            support = page.evaluate("mime=>document.createElement('audio').canPlayType(mime)", probe)
                            if not support:
                                if extension == 'wav':
                                    raise AssertionError('Required PCM WAV support is missing')
                                if extension not in unsupported:
                                    unsupported.append(extension)
                                    print(f'UNSUPPORTED: {extension} (native canPlayType returned empty)')
                                continue
                            verify(page, encoded, mime, transport, path, extension)
                            passed += 1
                            print(f'PASS: {extension} {transport} ({support}), native metadata, play, scrub, resume and destroy')
                        except Exception as error:
                            diagnostics = page.evaluate("""()=>window.player?{
                              status:player.state.status,duration:player.state.duration,
                              time:player.state.currentTime,seekable:player.state.seekable,
                              error:player.state.error,playError:window.playError}:null""")
                            failures.append(f'{extension}/{transport}: {error}; state={diagnostics}')
                            print('FAIL: ' + failures[-1])
                        finally:
                            page.close()
            assert passed >= 2 and not failures, '\n'.join(failures)
            print(f'PASS: {passed} supported format/transport cases; unsupported codecs: {unsupported}')
        finally:
            browser.close()
