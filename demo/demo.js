import { Playlist, createAudioPlayer, createWaveformPeaks, bindAudioWaveforms, loadAudioWaveform } from '../src/index.js';
import { mountAudioPlayer } from '../src/view.js';
import { createChoice } from '../src/view-choice.js';

// Generate original short test signals and measure the actual encoded samples.
function tone(frequency, seconds) {
  const sampleRate = 16000, frames = sampleRate * seconds;
  const buffer = new ArrayBuffer(44 + frames * 2), view = new DataView(buffer);
  const pcm = new Float32Array(frames);
  function ascii(offset, value) { for (let i=0;i<value.length;i++) view.setUint8(offset+i,value.charCodeAt(i)); }
  ascii(0,'RIFF');view.setUint32(4,36+frames*2,true);ascii(8,'WAVE');ascii(12,'fmt ');view.setUint32(16,16,true);
  view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,sampleRate,true);view.setUint32(28,sampleRate*2,true);
  view.setUint16(32,2,true);view.setUint16(34,16,true);ascii(36,'data');view.setUint32(40,frames*2,true);
  for (let i=0;i<frames;i++) {
    const t=i/sampleRate;
    const gain=Math.min(1,i/400,(frames-1-i)/400)*(.12+.88*Math.abs(Math.sin(t*2.7)*Math.sin(t*7.9)));
    const sample=Math.round(23000*gain*Math.sin(2*Math.PI*frequency*t));
    view.setInt16(44+i*2,sample,true); pcm[i]=sample/32768;
  }
  return {src:URL.createObjectURL(new Blob([buffer],{type:'audio/wav'})),waveform:createWaveformPeaks([pcm],80)};
}
const tracks=[tone(220,12),tone(330,16),tone(440,20)].map((track,i)=>({...track,id:'demo-'+i,title:['Pulse study','Slow phrases','Evening signal'][i],artist:'Generated test audio'}));
let urls=tracks.map(track=>track.src);
let generation=0;
const player=createAudioPlayer({playlist:new Playlist(tracks)});
const unbindWaveforms=bindAudioWaveforms(player,{
  // Do not send arbitrary user-selected compressed files through an extra
  // native decoder solely for visualization. Strict PCM is analyzed directly;
  // every other playable format retains the ordinary seek bar.
  load:(_track,signal,source)=>loadAudioWaveform(source,{signal,mode:'pcm-wav'})
});
const views=[
  mountAudioPlayer(document.querySelector('#compact'),player,{layout:'compact'}),
  mountAudioPlayer(document.querySelector('#standard'),player,{layout:'standard',timeline:'progress'}),
  mountAudioPlayer(document.querySelector('#expanded'),player,{layout:'playlist'})
];
const demo=document.querySelector('#demo'), theme=document.querySelector('#theme'), custom=document.querySelector('#custom');
const themeOptions=[{value:'auto',label:'System'},{value:'light',label:'Light'},{value:'dark',label:'Dark'}];
const themeChoice=createChoice(document,'Theme',value=>{
  demo.dataset.theme=value;for(const view of views)view.setTheme(value);
  themeChoice.update(themeOptions,value);
});
theme.append(themeChoice.element);themeChoice.update(themeOptions,'auto');
custom.addEventListener('change',()=>{demo.dataset.custom=String(custom.checked);});
const files=document.querySelector('#files'), message=document.querySelector('#message');
files.addEventListener('change',()=>{
  const selection=Array.from(files.files??[]); if(!selection.length)return;
  const next=[];
  try {
    for (const file of selection) next.push(URL.createObjectURL(file));
    const revision=++generation;
    player.setPlaylist(new Playlist(selection.map((file,i)=>({id:'local-'+revision+'-'+i,src:next[i],title:file.name}))));
    for(const url of urls)URL.revokeObjectURL(url);
    urls=next;message.textContent='Playlist replaced ('+selection.length+' tracks).';
  } catch {for(const url of next)URL.revokeObjectURL(url);message.textContent='Unable to load the selected files.';}
  finally {files.value='';}
});
window.addEventListener('pagehide',event=>{
  if(event.persisted)return;
  themeChoice.destroy();unbindWaveforms();for(const view of views)view.destroy();player.destroy();for(const url of urls)URL.revokeObjectURL(url);
});
