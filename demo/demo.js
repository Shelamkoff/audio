import { Playlist, createAudioPlayer } from '../src/index.js';
import { mountAudioPlayer } from '../src/view.js';

// Generate original short test signals; there are no network audio dependencies.
function tone(frequency, seconds) {
  const sampleRate = 16000, frames = sampleRate * seconds;
  const buffer = new ArrayBuffer(44 + frames * 2), view = new DataView(buffer);
  function ascii(offset, value) { for (let i=0;i<value.length;i++) view.setUint8(offset+i,value.charCodeAt(i)); }
  ascii(0,'RIFF');view.setUint32(4,36+frames*2,true);ascii(8,'WAVE');ascii(12,'fmt ');view.setUint32(16,16,true);
  view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,sampleRate,true);view.setUint32(28,sampleRate*2,true);
  view.setUint16(32,2,true);view.setUint16(34,16,true);ascii(36,'data');view.setUint32(40,frames*2,true);
  for (let i=0;i<frames;i++) { const gain=Math.min(1,i/400,(frames-1-i)/400);view.setInt16(44+i*2,Math.round(2300*gain*Math.sin(2*Math.PI*frequency*i/sampleRate)),true); }
  return URL.createObjectURL(new Blob([buffer],{type:'audio/wav'}));
}
let urls = [tone(220,4),tone(330,5),tone(440,6)];
let generation = 0;
const player = createAudioPlayer({playlist:new Playlist(urls.map((src,i)=>({id:'demo-'+i,src,title:'Test tone '+(i+1),artist:'Generated local audio'})))});
const expanded = mountAudioPlayer(document.querySelector('#expanded'),player,{layout:'playlist'});
const compact = mountAudioPlayer(document.querySelector('#compact'),player,{layout:'compact'});
const files = document.querySelector('#files'), message = document.querySelector('#message');
files.addEventListener('change',()=>{
  const selection=Array.from(files.files ?? []); if(!selection.length)return;
  const next=[];
  try {
    for (const file of selection) next.push(URL.createObjectURL(file));
    const revision=++generation;
    player.setPlaylist(new Playlist(selection.map((file,i)=>({id:'local-'+revision+'-'+i,src:next[i],title:file.name}))));
    for (const url of urls) URL.revokeObjectURL(url);
    urls=next;message.textContent='Playlist replaced ('+selection.length+' tracks).';
  } catch { for(const url of next)URL.revokeObjectURL(url);message.textContent='Unable to load the selected files.'; }
  finally {files.value='';}
});
window.addEventListener('pagehide',event=>{
  if(event.persisted)return;
  expanded.destroy();compact.destroy();player.destroy();for(const url of urls)URL.revokeObjectURL(url);
});
