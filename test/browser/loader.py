"""Exercise the actual Web Audio decoder and the bounded fetch path."""
import base64
import io
import os
from pathlib import Path
import wave
from playwright.sync_api import sync_playwright
from launch import launch_browser

root = Path(__file__).resolve().parents[2]
files = {name: (root / 'src' / name).read_text() for name in (
    'waveform.js', 'playlist.js', 'playback-order.js', 'player.js', 'waveform-loader.js', 'index.js'
)}
fixture = io.BytesIO()
with wave.open(fixture, 'wb') as audio:
    audio.setnchannels(1)
    audio.setsampwidth(2)
    audio.setframerate(16000)
    # Two equal time intervals, with exact PCM peaks of 0.25 and 0.75.
    audio.writeframes((8192).to_bytes(2, 'little', signed=True)*16000 + (-24576).to_bytes(2, 'little', signed=True)*16000)
encoded = fixture.getvalue()

with sync_playwright() as playwright:
    browser = launch_browser(playwright)
    page = browser.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.set_content('<base href="https://audio.test/"><main>Audio test</main>')
    result = page.evaluate(r'''async ({files, wav}) => {
      const urls = {};
      for (const [name, source] of Object.entries(files)) {
        const linked = source.replace(/(from ['"])\.\/(.*?)['"]/g, (_, prefix, dependency) => prefix + urls[dependency] + "'");
        urls[name] = URL.createObjectURL(new Blob([linked], {type:'text/javascript'}));
      }
      const {loadAudioWaveform,bindAudioWaveforms,Playlist,createAudioPlayer}=await import(urls['index.js']);
      const blob=new Blob([Uint8Array.from(atob(wav),c=>c.charCodeAt(0))],{type:'audio/wav'});
      async function rejected(promise) {try {await promise;return null;}catch(e){return e.name;}}
      const local=await loadAudioWaveform(blob,{bins:2});
      const frame=document.createElement('iframe');document.body.append(frame);
      const foreignBlob=new frame.contentWindow.Blob([blob],{type:'audio/wav'});
      const foreignFile=new frame.contentWindow.File([blob],'voice.wav',{type:'audio/wav'});
      if(foreignBlob instanceof Blob || foreignFile instanceof Blob)throw Error('Fixture did not cross realms');
      const crossBlob=await loadAudioWaveform(foreignBlob,{bins:2});
      const crossFile=await loadAudioWaveform(foreignFile,{bins:2});
      const crossLimit=await rejected(loadAudioWaveform(foreignFile,{maxBytes:100}));
      frame.remove();
      const src=URL.createObjectURL(blob);
      const remote=await loadAudioWaveform(src,{bins:2});
      const limit=await rejected(loadAudioWaveform(src,{maxBytes:100}));
      const nativeFetch=window.fetch;let partial;
      try {
        window.fetch=async(url,options)=>{if(url!=='https://audio.test/partial.wav'||options.credentials!=='same-origin')throw Error('Incorrect fetch contract');return new Response(new Uint8Array(100),{status:206});};
        partial=await rejected(loadAudioWaveform('/partial.wav'));
      } finally {window.fetch=nativeFetch;}
      const duration=await rejected(loadAudioWaveform(blob,{maxDuration:1}));
      const samples=await rejected(loadAudioWaveform(blob,{maxSamples:100}));
      const corrupt=await rejected(loadAudioWaveform(new Blob(['not audio'])));
      const ctrl=new AbortController();const interrupted=loadAudioWaveform(blob,{signal:ctrl.signal});ctrl.abort();
      const abort=await rejected(interrupted);
      // Native signal dependency must survive an earlier host abort listener
      // stopping propagation. Exercise an actual pending ReadableStream read.
      const blocked=new AbortController();let blockedPull,blockedController,blockedCanceled=0;
      blocked.signal.addEventListener('abort',event=>event.stopImmediatePropagation());
      const reading=new Promise(resolve=>{blockedPull=resolve;});
      const blockedBody=new ReadableStream({start(c){blockedController=c;},
        pull(){blockedPull();return new Promise(()=>{});},cancel(){blockedCanceled++;}},{highWaterMark:0});
      let blockedResult,blockedLocked,timer;
      try{
        window.fetch=async()=>new Response(blockedBody);
        const reason=new Error('blocked abort delivery');
        const pending=loadAudioWaveform('/blocked',{signal:blocked.signal}).then(()=>false,error=>error===reason);
        await reading;
        blocked.abort(reason);
        blockedResult=await Promise.race([pending,new Promise(resolve=>{timer=setTimeout(()=>resolve('timeout'),1000);})]);
        blockedLocked=blockedBody.locked;
        if(blockedResult==='timeout'){blockedController.close();await pending;}
      }finally{clearTimeout(timer);window.fetch=nativeFetch;}
      // A stream without a declared length still must be capped and canceled.
      const original=window.fetch;let canceled=false;
      try {
        window.fetch=async()=>new Response(new ReadableStream({pull(c){c.enqueue(new Uint8Array(64));},cancel(){canceled=true;}}));
        var streamed=await rejected(loadAudioWaveform('/stream',{maxBytes:100}));
      } finally {window.fetch=original;}
      const player=createAudioPlayer({playlist:new Playlist([{id:'a',src}])});
      const stop=bindAudioWaveforms(player,{load:(track,signal,source)=>{
        if(track.src!==src||source!==src||player.state.currentSource!==source)throw Error('Incorrect resolved source contract');
        return loadAudioWaveform(source,{bins:2,signal});
      }});
      window.player=player;window.stop=stop;window.src=src;
      return {local,remote,crossBlob,crossFile,crossLimit,partial,limit,duration,samples,corrupt,abort,streamed,canceled,blockedResult,blockedLocked,blockedCanceled};
    }''', {'files':files, 'wav':base64.b64encode(encoded).decode()})
    for key in ['local','remote','crossBlob','crossFile']:
        assert len(result[key]) == 2 and abs(result[key][0]-.25)<.001 and abs(result[key][1]-.75)<.001, result
    assert result['partial']=='NetworkError', result
    for key in ['limit','crossLimit','duration','samples','streamed']:
        assert result[key]=='RangeError', result
    assert result['corrupt'] is not None and result['abort']=='AbortError' and result['canceled'], result
    assert result['blockedResult'] is True and result['blockedLocked'] is False and result['blockedCanceled']==1, result
    page.wait_for_function("player.state.currentTrack.waveform?.length===2")
    assert page.evaluate('player.state.currentTrack.waveform[1]>.749')
    assert page.evaluate('player.state.error===null')
    page.evaluate('stop();player.destroy();URL.revokeObjectURL(src)')
    assert not errors, errors
    print('PASS: native PCM decode, Blob URL fetch, simulated partial responses and corrupt files, byte/duration/sample limits, cancellation and binding')
    browser.close()
