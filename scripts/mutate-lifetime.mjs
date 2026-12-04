// Curated reachability regressions. Run each mutation in an isolated copy.
// Only a matching assertion about retained native-play objects is a kill.
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root=fileURLToPath(new URL('../',import.meta.url));
const mutations=[
  {
    label:'retain the rejected public request in the native promise reaction',
    edits:[
      ['function observeNativePlay(native,reaction) {','function observeNativePlay(native,attempt) {'],
      ['void Promise.resolve(native).then(()=>reaction.settle?.(),error=>reaction.settle?.(playFailure(error)));',
       'void Promise.resolve(native).then(()=>attempt.reaction.settle?.(),error=>attempt.reaction.settle?.(playFailure(error)));'],
      ['observeNativePlay(media.play(),attempt.reaction);','observeNativePlay(media.play(),attempt);']
    ],
    retained:100
  },
  {
    label:'retain the controller callback after canceling native play',
    edits:[['if(pending){pending.reaction.settle=null;pending.reject(aborted());}','if(pending){pending.reject(aborted());}']],
    retained:67
  },
  {
    label:'retain the controller callback after native media failure',
    edits:[['if(pending){pending.reaction.settle=null;pending.reject(asException(reason));}','if(pending){pending.reject(asException(reason));}']],
    retained:33
  }
];
const workspace=mkdtempSync(join(tmpdir(),'audio-lifetime-mutation-'));
try{
  mkdirSync(join(workspace,'src'));mkdirSync(join(workspace,'scripts'));
  writeFileSync(join(workspace,'package.json'),JSON.stringify({type:'module'}));
  for(const name of readdirSync(join(root,'src')).filter(name=>name.endsWith('.js'))) {
    copyFileSync(join(root,'src',name),join(workspace,'src',name));
  }
  copyFileSync(join(root,'scripts/check-core-lifetime.mjs'),join(workspace,'scripts/check-core-lifetime.mjs'));
  copyFileSync(join(root,'scripts/check-decode-lifetime.mjs'),join(workspace,'scripts/check-decode-lifetime.mjs'));
  copyFileSync(join(root,'scripts/check-provider-lifetime.mjs'),join(workspace,'scripts/check-provider-lifetime.mjs'));
  const player=join(workspace,'src/player.js');
  const original=readFileSync(player,'utf8');
  const env={...process.env};delete env.NODE_V8_COVERAGE;delete env.NODE_OPTIONS;
  const run=(scenario='check-core-lifetime.mjs')=>spawnSync(process.execPath,['--expose-gc',join('scripts',scenario)],
    {cwd:workspace,env,encoding:'utf8',timeout:30000,maxBuffer:2*1024*1024});
  const baseline=run();
  if(baseline.error||baseline.status!==0)throw Error('Unmutated GC check must pass:\n'+(baseline.error??baseline.stdout+baseline.stderr));
  console.log(baseline.stdout.trim());
  let killed=0;
  for(const mutation of mutations){
    let source=original;
    for(const [from,to] of mutation.edits){
      if(from===to||source.split(from).length!==2)throw Error('Nonunique mutation: '+mutation.label);
      source=source.replace(from,()=>to);
    }
    writeFileSync(player,source);
    let result;
    try{result=run();}finally{writeFileSync(player,original);}
    const output=result.stdout+'\n'+result.stderr;
    const match=output.match(/Retained pairs: (\d+)\/320; controllers: (\d+); media: (\d+)/);
    // Exact expected retention per cancellation branch. Reject unrelated
    // assertions, syntax/import failures, timeout or crashes.
    if(!result.error&&result.status===1&&output.includes('ERR_ASSERTION')&&
      match&&Number(match[1])===mutation.retained&&Number(match[2])===mutation.retained&&
      output.includes('superseded pending native play')){
      killed++;console.log('KILLED: '+mutation.label+' ('+match[1]+' retained controllers)');
    }else{
      console.error('UNCONFIRMED: '+mutation.label+'\n'+(result.error??output.slice(0,2400)));
    }
  }
  const decodeBaseline=run('check-decode-lifetime.mjs');
  if(decodeBaseline.error||decodeBaseline.status!==0)throw Error('Unmutated decode GC check must pass:\n'+(decodeBaseline.error??decodeBaseline.stdout+decodeBaseline.stderr));
  console.log(decodeBaseline.stdout.trim());
  const loader=join(workspace,'src/waveform-loader.js');
  const originalLoader=readFileSync(loader,'utf8');
  const from='observeAbortable(promise,callbacks,discard);';
  const to='promise.then(value=>{cleanup();resolve(value);},error=>{cleanup();reject(error);});';
  if(originalLoader.split(from).length!==2)throw Error('Nonunique decoder retention mutation');
  writeFileSync(loader,originalLoader.replace(from,to));
  let decodeMutant;
  try{decodeMutant=run('check-decode-lifetime.mjs');}finally{writeFileSync(loader,originalLoader);}
  const decodeOutput=decodeMutant.stdout+'\n'+decodeMutant.stderr;
  if(!decodeMutant.error&&decodeMutant.status===1&&decodeOutput.includes('ERR_ASSERTION')&&
    decodeOutput.includes('Retained aborted decoder signals: 100/100; host payloads: 100/100')){
    killed++;console.log('KILLED: retain aborted waveform signal in native decoder reaction (100 signals and host payloads)');
  }else console.error('UNCONFIRMED: decoder retention\n'+(decodeMutant.error??decodeOutput.slice(0,2400)));
  const providerBaseline=run('check-provider-lifetime.mjs');
  if(providerBaseline.error||providerBaseline.status!==0)throw Error('Unmutated provider GC check must pass:\n'+(providerBaseline.error??providerBaseline.stdout+providerBaseline.stderr));
  console.log(providerBaseline.stdout.trim());
  const providerFrom='scheduleJob(current.reaction);';
  const providerTo='current.reaction.retainedTrack=track;scheduleJob(current.reaction);';
  if(originalLoader.split(providerFrom).length!==2)throw Error('Nonunique provider retention mutation');
  writeFileSync(loader,originalLoader.replace(providerFrom,providerTo));
  let providerMutant;
  try{providerMutant=run('check-provider-lifetime.mjs');}finally{writeFileSync(loader,originalLoader);}
  const providerOutput=providerMutant.stdout+'\n'+providerMutant.stderr;
  if(!providerMutant.error&&providerMutant.status===1&&providerOutput.includes('ERR_ASSERTION')&&
    providerOutput.includes('Retained canceled provider tracks: 100/100; controllers: 0/100')){
    killed++;console.log('KILLED: retain canceled provider track metadata (100 tracks)');
  }else console.error('UNCONFIRMED: provider metadata retention\n'+(providerMutant.error??providerOutput.slice(0,2400)));
  const total=mutations.length+2;
  console.log('Curated lifetime mutants: '+killed+'/'+total+' killed.');
  if(killed!==total)process.exitCode=1;
}finally{rmSync(workspace,{recursive:true,force:true});}
