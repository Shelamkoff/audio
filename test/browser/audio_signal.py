"""Capture real decoded PCM through Web Audio during a Chromium scrub.

This measures the stable preview's silence and the resumed recording segment,
not speaker output or sample-perfect transients at the pause/seek boundary.
"""
import base64
import io
import math
from pathlib import Path
import struct
import wave
from playwright.sync_api import sync_playwright
from launch import launch_browser

root = Path(__file__).resolve().parents[2]
files = {name: (root / 'src' / name).read_text() for name in (
    'waveform.js', 'playlist.js', 'playback-order.js', 'player.js',
    'waveform-loader.js', 'index.js'
)}
rate = 16000
samples = bytearray(30 * rate * 2)
for i in range(30 * rate):
    frequency = 220 if i < 10 * rate else 880
    value = round(12000 * math.sin(2 * math.pi * frequency * i / rate))
    struct.pack_into('<h', samples, i * 2, value)
fixture = io.BytesIO()
with wave.open(fixture, 'wb') as audio:
    audio.setnchannels(1); audio.setsampwidth(2); audio.setframerate(rate)
    audio.writeframes(samples)

with sync_playwright() as playwright:
    browser = launch_browser(playwright)
    page = browser.new_page()
    page.set_default_timeout(10000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.set_content('<button id="start">Play</button>')
    page.evaluate(r'''async ({files,wav})=>{
      const urls={};
      for(const [name,source] of Object.entries(files)){
        const linked=source.replace(/(from ['"])\.\/(.*?)['"]/g,(_,prefix,dependency)=>prefix+urls[dependency]+"'");
        urls[name]=URL.createObjectURL(new Blob([linked],{type:'text/javascript'}));
      }
      const {Playlist,createAudioPlayer}=await import(urls['index.js']);
      for(const url of Object.values(urls))URL.revokeObjectURL(url);
      window.src=URL.createObjectURL(new Blob([Uint8Array.from(atob(wav),c=>c.charCodeAt(0))],{type:'audio/wav'}));
      const create=document.createElement;
      document.createElement=function(tag,...args){const node=create.call(this,tag,...args);if(tag==='audio')window.media=node;return node;};
      try{window.player=createAudioPlayer({playlist:new Playlist([{id:'tone',src}])});}
      finally{document.createElement=create;}
      const descriptor=Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,'currentTime');
      window.writes=0;
      Object.defineProperty(media,'currentTime',{configurable:true,get(){return descriptor.get.call(this);},
        set(value){writes++;descriptor.set.call(this,value);}});
      window.context=new AudioContext();
      // This test-only legacy PCM callback works in an offline, insecure
      // fixture document. The production library does not use this API.
      window.meter=context.createScriptProcessor(4096,1,1);
      window.mediaSource=context.createMediaElementSource(media);
      mediaSource.connect(meter);meter.connect(context.destination);
      window.pcmFrames=[];window.pcmPhase='idle';
      meter.onaudioprocess=event=>{
        const samples=event.inputBuffer.getChannelData(0);
        let sum=0,peak=0,crossings=0,previous=0;
        for(const sample of samples){
          sum+=sample*sample;peak=Math.max(peak,Math.abs(sample));
          const sign=Math.sign(sample);
          if(sign!==0){if(previous!==0&&previous!==sign)crossings++;previous=sign;}
        }
        pcmFrames.push({phase:pcmPhase,rms:Math.sqrt(sum/samples.length),peak,frequency:crossings*context.sampleRate/(2*samples.length)});
        // Output is intentionally silent; only input PCM is measured.
      };
      document.querySelector('#start').addEventListener('click',()=>{
        pcmPhase='before';
        void context.resume();void player.play().catch(error=>{window.playError=error.name;});
      });
    }''', {'files':files, 'wav':base64.b64encode(fixture.getvalue()).decode()})
    try:
        page.wait_for_function("player.state.duration===30 && player.state.seekable.length===1 && player.state.seekable[0].end>=30")
        page.locator('#start').click()
        page.wait_for_function("player.state.status==='playing' && !player.state.playPending && pcmFrames.filter(x=>x.phase==='before'&&x.rms>.12).length>=5")
        before = page.evaluate("pcmFrames.filter(x=>x.phase==='before').slice(-4)")
        assert all(.12 < x['rms'] < .4 and abs(x['frequency']-220)<30 for x in before), before
        page.evaluate('''async()=>{
          window.session=player.beginScrub();window.pausedTime=media.currentTime;
          pcmPhase='drag';
          for(let i=0;i<25;i++){
            session.preview(12+i*.12);
            await new Promise(resolve=>setTimeout(resolve,25));
          }
          session.preview(15);
        }''')
        page.wait_for_function("pcmFrames.filter(x=>x.phase==='drag').length>=10")
        during = page.evaluate("pcmFrames.filter(x=>x.phase==='drag').slice(-5)")
        assert all(x['rms']<=1e-5 and x['peak']<=1e-4 for x in during), during
        assert page.evaluate('media.paused && writes===0 && player.state.scrubTime===15 && Math.abs(media.currentTime-pausedTime)<.05')
        page.evaluate('''async()=>{pcmPhase='after';await session.commit();}''')
        page.wait_for_function("player.state.status==='playing'&&!player.state.playPending&&pcmFrames.filter(x=>x.phase==='after'&&x.rms>.12).length>=5")
        after = page.evaluate("pcmFrames.filter(x=>x.phase==='after').slice(-4)")
        assert all(.12 < x['rms'] < .4 and abs(x['frequency']-880)<30 for x in after), after
        assert page.evaluate('writes===1 && player.state.scrubTime===null && player.state.currentTime>=15')
        assert not errors, errors
        print('PASS: real decoded PCM before scrub, silent stable preview, resumed target-frequency PCM, one native seek', {
            'beforeRms':max(x['rms'] for x in before), 'previewPeak':max(x['peak'] for x in during),
            'afterRms':max(x['rms'] for x in after), 'afterFrequency':sum(x['frequency'] for x in after)/len(after)})
    finally:
        page.evaluate('''async()=>{player.destroy();mediaSource.disconnect();meter.disconnect();meter.onaudioprocess=null;await context.close();URL.revokeObjectURL(src);}''')
        browser.close()
