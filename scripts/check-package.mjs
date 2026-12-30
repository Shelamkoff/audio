// Exercise the published boundary rather than resolving modules from the source tree.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root=fileURLToPath(new URL('../',import.meta.url));
const npm=process.env.npm_execpath;
assert.ok(npm,'Run with npm run test:package');
const tsc=process.env.AUDIO_TSC_PATH??createRequire(import.meta.url).resolve('typescript/bin/tsc');
function execute(program,args,cwd){
  const result=spawnSync(program,args,{cwd,encoding:'utf8',timeout:120000,maxBuffer:4*1024*1024});
  if(result.error||result.status!==0)throw Error(`${args[0]} failed:\n${result.error??result.stdout+result.stderr}`);
  return result.stdout;
}
const workspace=mkdtempSync(join(tmpdir(),'audio-package-'));
try {
  const [packed]=JSON.parse(execute(process.execPath,[npm,'pack','--json','--pack-destination',workspace],root));
  const names=new Set(packed.files.map(file=>file.path));
  for(const path of ['package.json','README.md','LICENSE','src/index.js','src/view.js','src/styles.css','src/styles.d.ts','types/index.d.ts','types/view.d.ts'])assert.ok(names.has(path),`Archive is missing ${path}`);
  for(const path of names)assert.ok(path==='package.json'||path==='README.md'||path==='LICENSE'||path.startsWith('src/')||path.startsWith('types/'),`Unexpected packaged file: ${path}`);
  const consumer=join(workspace,'consumer');mkdirSync(consumer);
  writeFileSync(join(consumer,'package.json'),JSON.stringify({name:'audio-package-consumer',private:true,type:'module'}));
  execute(process.execPath,[npm,'install','--offline','--ignore-scripts','--no-audit','--no-fund','--package-lock=false',join(workspace,packed.filename)],consumer);
  const installed=join(consumer,'node_modules','@shelamkoff','audio');
  for(const file of ['src/index.js','src/view.js','src/styles.css','src/styles.d.ts','README.md','LICENSE']){
    assert.deepEqual(readFileSync(join(installed,file)),readFileSync(join(root,file)),`Installed file differs: ${file}`);
  }
  writeFileSync(join(consumer,'runtime.mjs'),`import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as audio from '@shelamkoff/audio';
import * as view from '@shelamkoff/audio/view';
assert.deepEqual(Object.keys(audio).sort(),['Playlist','bindAudioWaveforms','createAudioPlayer','createTrack','createWaveformPeaks','loadAudioWaveform']);
assert.deepEqual(Object.keys(view),['mountAudioPlayer']);
assert.equal(typeof globalThis.document,'undefined');
assert.throws(()=>audio.createAudioPlayer(),{name:'NotSupportedError'});
assert.equal(new audio.Playlist([{id:'voice',src:'/voice.wav'}]).at(0).id,'voice');
assert.ok(readFileSync(new URL(import.meta.resolve('@shelamkoff/audio/styles.css')),'utf8').includes('.audio-player'));
assert.throws(()=>import.meta.resolve('@shelamkoff/audio/src/player.js'),{code:'ERR_PACKAGE_PATH_NOT_EXPORTED'});
`);
  execute(process.execPath,['runtime.mjs'],consumer);
  writeFileSync(join(consumer,'consumer.ts'),`import { Playlist, createAudioPlayer, bindAudioWaveforms, loadAudioWaveform, type AudioPlayer, type PlayerState, type ScrubSession, type WaveformLoadOptions } from '@shelamkoff/audio';
import { mountAudioPlayer, type AudioPlayerView, type ViewOptions } from '@shelamkoff/audio/view';
import '@shelamkoff/audio/styles.css';
const player: AudioPlayer = createAudioPlayer({playlist:new Playlist([{id:'voice',src:'/voice.wav',waveform:[.5]}])});
const options: ViewOptions = {layout:'compact',theme:'dark',waveformScale:'absolute'};
const view: AudioPlayerView=mountAudioPlayer(document.createElement('div'),player,options);
const off=player.subscribe((state:PlayerState)=>{
  // @ts-expect-error public state must be readonly
  state.volume=.5;
});
// @ts-expect-error subscribers requiring a receiver must be explicitly bound
player.subscribe(function(this:{render():void},state){this.render();});
const partialLabels=mountAudioPlayer(document.createElement('div'),player,{labels:{play:undefined,volume:'Loudness'}});
partialLabels.destroy();
// @ts-expect-error explicit null is not a label or an unspecified value
mountAudioPlayer(document.createElement('div'),player,{labels:{play:null}});
// @ts-expect-error invalid waveform scale must fail
mountAudioPlayer(document.createElement('div'),player,{waveformScale:'invalid'});
// @ts-expect-error invalid layout must fail
mountAudioPlayer(document.createElement('div'),player,{layout:'invalid'});
const unbind=bindAudioWaveforms(player,{load:(_track,_signal,source)=>{const url:string=source;return url?null:null;}});
const owner={peaks:[.25],report(error:unknown){void error;}};
function provide(this:typeof owner){return this.peaks;}
function report(this:typeof owner,error:unknown){this.report(error);}
// @ts-expect-error a detached waveform provider must not require a receiver
bindAudioWaveforms(player,{load:provide});
// @ts-expect-error a detached waveform error handler must not require a receiver
bindAudioWaveforms(player,{load:()=>null,onError:report});
// @ts-expect-error a detached subscriber error handler must not require a receiver
createAudioPlayer({onListenerError:report});
const boundPlayer=createAudioPlayer({onListenerError:report.bind(owner)});
const boundDispose=bindAudioWaveforms(boundPlayer,{load:provide.bind(owner),onError:report.bind(owner)});
boundDispose();boundPlayer.destroy();
const pcmOptions: WaveformLoadOptions={mode:'pcm-wav',timeoutMs:null,maxBytes:4096,maxSamples:1024,maxDuration:2,bins:32};
const peaks: readonly number[]=await loadAudioWaveform(new Blob(),pcmOptions);
// @ts-expect-error analysis mode is a closed union
await loadAudioWaveform('/voice.wav',{mode:'other'});
// @ts-expect-error timeout is numeric or null
await loadAudioWaveform('/voice.wav',{timeoutMs:'1000'});
// @ts-expect-error returned peak data must be readonly
peaks[0]=1;
const currentSource:string|null=player.state.currentSource;
const currentArtwork:string|null=player.state.currentArtwork;
// @ts-expect-error resolved artwork is readonly
player.state.currentArtwork=currentArtwork;
// @ts-expect-error resolved source is readonly
player.state.currentSource=currentSource;
const scrub: ScrubSession=player.beginScrub();
await scrub.cancel();off();unbind();view.destroy();player.destroy();
`);
  const compilerArgs=['--target','ES2022','--lib','ES2022,DOM','--strict','--exactOptionalPropertyTypes','--noUncheckedIndexedAccess','--noUncheckedSideEffectImports','--noEmit'];
  execute(process.execPath,[tsc,...compilerArgs,'--module','NodeNext','--moduleResolution','NodeNext','consumer.ts'],consumer);
  execute(process.execPath,[tsc,...compilerArgs,'--module','ESNext','--moduleResolution','Bundler','consumer.ts'],consumer);
  console.log(`PASS: installed ${packed.filename}; SSR exports, CSS resolution, declaration contracts (NodeNext and Bundler), ${names.size} packaged files`);
}finally{rmSync(workspace,{recursive:true,force:true});}
