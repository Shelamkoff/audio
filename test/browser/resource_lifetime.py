"""Chromium reachability and large-playlist stress (not a visual baseline)."""
import base64
import io
from pathlib import Path
import wave
from playwright.sync_api import sync_playwright
from launch import launch_browser

root = Path(__file__).resolve().parents[2]
files = {name: (root / 'src' / name).read_text() for name in (
    'waveform.js', 'playlist.js', 'playback-order.js', 'player.js', 'waveform-loader.js',
    'index.js', 'view-graphics.js', 'view-choice.js', 'view.js'
)}
fixture = io.BytesIO()
with wave.open(fixture, 'wb') as audio:
    audio.setnchannels(1); audio.setsampwidth(2); audio.setframerate(8000)
    audio.writeframes(bytes(8000 * 2 * 10))

with sync_playwright() as playwright:
    browser = launch_browser(playwright)
    page = browser.new_page(viewport={'width': 800, 'height': 850})
    page.set_default_timeout(10000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.set_content('<main id="host"></main>')
    # Deterministic fixture layout; original CSS and geometry are tested by
    # the separate scrub/choice/waveform scenarios.
    page.add_style_tag(content='''
      .audio-player svg{width:20px;height:20px}
      .audio-player__waveform{height:20px}
      .audio-player__seek-area{position:relative;width:240px;height:44px}
      .audio-player__seek{width:240px;height:44px;position:absolute;inset:0}
      .audio-player__progress-rail{width:220px;height:6px}
      .audio-player__track{display:flex;align-items:center;min-height:32px}
      .audio-player [hidden]{display:none!important}
      .audio-choice__panel[popover]{position:fixed;inset:auto;margin:0}
      .audio-choice__panel{max-height:var(--_audio-select-available-height,300px);overflow:auto}
      .audio-choice__option{min-height:32px}
    ''')
    page.evaluate(r'''async ({files,wav})=>{
      const urls={};
      for(const [name,source] of Object.entries(files)){
        const linked=source.replace(/(from ['"])\.\/(.*?)['"]/g,(_,prefix,dependency)=>prefix+urls[dependency]+"'");
        urls[name]=URL.createObjectURL(new Blob([linked],{type:'text/javascript'}));
      }
      const {Playlist,createAudioPlayer}=await import(urls['index.js']);
      const {mountAudioPlayer}=await import(urls['view.js']);
      for(const url of Object.values(urls))URL.revokeObjectURL(url);
      window.src=URL.createObjectURL(new Blob([Uint8Array.from(atob(wav),c=>c.charCodeAt(0))],{type:'audio/wav'}));
      window.cases=[];window.kept=[];window.frames=new Set();window.observers=new Set();
      const request=window.requestAnimationFrame.bind(window),cancel=window.cancelAnimationFrame.bind(window);
      window.requestAnimationFrame=cb=>{const id=request(t=>{frames.delete(id);cb(t);});frames.add(id);return id;};
      window.cancelAnimationFrame=id=>{frames.delete(id);cancel(id);};
      for(const name of ['ResizeObserver','IntersectionObserver']){
        const Native=window[name];if(Native)window[name]=class extends Native{
          observe(target){super.observe(target);observers.add(this);}
          disconnect(){super.disconnect();observers.delete(this);}
        };
      }
      const create=document.createElement.bind(document);
      let mediaRef;
      document.createElement=(...args)=>{const node=create(...args);if(node instanceof HTMLAudioElement)mediaRef=new WeakRef(node);return node;};
      const waitReady=player=>player.state.status==='ready'?Promise.resolve():new Promise((resolve,reject)=>{
        const timeout=setTimeout(()=>{off();reject(Error('audio metadata timed out'));},5000);
        const off=player.subscribe(state=>{if(state.status==='ready'||state.status==='error'){
          clearTimeout(timeout);off();state.status==='ready'?resolve():reject(Error('audio fixture failed'));
        }});
      });
      window.cycle=async()=>{
        for(let i=0;i<60;i++){
          const holder=create('div');document.querySelector('#host').append(holder);
          const player=createAudioPlayer({playlist:new Playlist(i%3===0?[]:[{id:'a',src,title:'a',waveform:[.3,.7]}])});
          const view=mountAudioPlayer(holder,player,{layout:i%2?'compact':'playlist'});
          const root=holder.querySelector('.audio-player');view.setTheme('dark');
          if(i%3===1){
            root.querySelector('.audio-player__rate').click();
            if(root.querySelector('.audio-player__rate').getAttribute('aria-expanded')!=='true')throw Error('choice did not open');
          }
          if(i%3===2){
            await waitReady(player);
            const seek=root.querySelector('.audio-player__seek');seek.focus();
            seek.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));
            if(player.state.scrubTime===null)throw Error('scrub fixture did not start');
          }
          view.destroy();view.destroy();
          if(player.state.scrubTime!==null||frames.size||observers.size||root.isConnected)throw Error('view teardown left active resources');
          player.destroy();holder.remove();
          cases.push({player:new WeakRef(player),root:new WeakRef(root),media:mediaRef});
          if(i%4!==0)kept.push(view);
        }
      };
      window.pendingView=async()=>{
        const holder=create('div');document.querySelector('#host').append(holder);
        const player=createAudioPlayer({playlist:new Playlist([{id:'pending',src,title:'Pending'}])});
        await waitReady(player);
        const view=mountAudioPlayer(holder,player);
        const root=holder.querySelector('.audio-player');
        const original=HTMLMediaElement.prototype.play;
        let settle;
        const pending=new Promise(resolve=>{settle=resolve;});
        // Deterministically hold the native play reaction pending while the
        // controller remains owned by the host (as with a stalled stream).
        try{HTMLMediaElement.prototype.play=()=>pending;root.querySelector('.audio-player__button--primary').click();}
        finally{HTMLMediaElement.prototype.play=original;}
        if(!player.state.playPending)throw Error('pending fixture did not start');
        view.destroy();holder.remove();
        window.pendingFixture={player,view,pending,settle,root:new WeakRef(root)};
      };
      window.loadTest=()=>{
        const count=10000;
        const holder=create('div');document.querySelector('#host').append(holder);
        const playlist=new Playlist(Array.from({length:count},(_,i)=>({id:String(i),src,title:'Track '+i})));
        const player=createAudioPlayer({playlist,preload:'none'});
        const t0=performance.now();const view=mountAudioPlayer(holder,player);const mounted=performance.now()-t0;
        const list=holder.querySelector('.audio-player__list'),first=list.firstElementChild,last=list.lastElementChild;
        const observer=new MutationObserver(()=>{});observer.observe(list,{childList:true,attributes:true,subtree:true});
        const t1=performance.now();player.setPlaylist(playlist.withUpdatedTrack({...playlist.get('9999'),title:'Renamed'}));const edited=performance.now()-t1;
        const changes=observer.takeRecords().length;
        const stable=first===list.firstElementChild&&last===list.lastElementChild&&last.querySelector('.audio-player__track-title').textContent==='Renamed';
        const t2=performance.now();player.setPlaylist(player.state.playlist.withMovedTrack('9999',0));const moved=performance.now()-t2;
        const order=list.firstElementChild===last&&list.children.length===count&&list.children[1]===first;
        const moveChanges=observer.takeRecords().length;
        player.setPlaylist(player.state.playlist.withMovedTrack('9999',9999));
        const reverseChanges=observer.takeRecords().length;
        const restored=list.firstElementChild===first&&list.lastElementChild===last;
        player.setPlaylist(player.state.playlist.withInsertedTrack(count,{id:'new',src,title:'New'}));
        const appendChanges=observer.takeRecords().length;
        const appended=list.children.length===count+1&&list.children[count-1]===last;
        player.setPlaylist(player.state.playlist.withoutTrack('new'));
        const removeChanges=observer.takeRecords().length;observer.disconnect();
        const removed=list.children.length===count&&list.lastElementChild===last;
        view.destroy();player.destroy();holder.remove();
        return {count,mounted,edited,moved,changes,moveChanges,reverseChanges,appendChanges,removeChanges,stable,order,restored,appended,removed};
      };
      // Compare arbitrary small permutations against an independent O(n²)
      // longest-subsequence oracle. The minimum moved row count is n-LIS.
      window.permutationTest=()=>{
        const holder=create('div');document.querySelector('#host').append(holder);
        let ids=Array.from({length:12},(_,i)=>String(i));
        const track=id=>({id,src,title:'Track '+id});
        const player=createAudioPlayer({playlist:new Playlist(ids.map(track)),preload:'none'});
        const view=mountAudioPlayer(holder,player),list=holder.querySelector('.audio-player__list');
        const nodes=new Map(ids.map((id,i)=>[id,list.children[i]]));
        const observer=new MutationObserver(()=>{});observer.observe(list,{childList:true});
        let seed=381729;
        for(let trial=0;trial<40;trial++){
          const next=[...ids];
          for(let i=next.length-1;i>0;i--){seed=(Math.imul(seed,1664525)+1013904223)>>>0;const j=seed%(i+1);[next[i],next[j]]=[next[j],next[i]];}
          const values=next.map(id=>ids.indexOf(id)),dp=values.map(()=>1);
          for(let i=0;i<values.length;i++)for(let j=0;j<i;j++)if(values[j]<values[i])dp[i]=Math.max(dp[i],dp[j]+1);
          const maximumMoves=ids.length-Math.max(...dp);
          player.setPlaylist(new Playlist(next.map(track)));
          const changes=observer.takeRecords();
          const moves=changes.reduce((sum,r)=>sum+r.addedNodes.length,0);
          if(moves!==maximumMoves||next.some((id,i)=>list.children[i]!==nodes.get(id)))return {trial,moves,maximumMoves};
          ids=next;
        }
        observer.disconnect();view.destroy();player.destroy();holder.remove();return null;
      };
    }''', {'files':files, 'wav':base64.b64encode(fixture.getvalue()).decode()})
    page.evaluate('cycle()')
    cdp = page.context.new_cdp_session(page)
    for _ in range(10):
        cdp.send('HeapProfiler.collectGarbage')
        page.wait_for_timeout(40)
    retained = page.evaluate('''cases.reduce((result,c)=>{
      if(c.player.deref())result.players++;if(c.root.deref())result.roots++;if(c.media.deref())result.media++;
      return result;
    },{players:0,roots:0,media:0})''')
    assert retained == {'players':0,'roots':0,'media':0}, retained
    assert page.evaluate('kept.length===45 && frames.size===0 && observers.size===0')
    print('PASS: 60 controller/view cycles, 45 retained destroyed handles, no retained controllers, roots or media elements')
    page.evaluate('pendingView()')
    for _ in range(10):
        cdp.send('HeapProfiler.collectGarbage')
        page.wait_for_timeout(40)
    assert page.evaluate('pendingFixture.player.state.playPending && !pendingFixture.root.deref()'), 'pending command retained destroyed view'
    page.evaluate('pendingFixture.player.destroy();pendingFixture.settle();delete window.pendingFixture')
    print('PASS: destroyed view is collectible while its controller and native play promise remain live')
    load = page.evaluate('loadTest()')
    assert all(load[key] for key in ('stable','order','restored','appended','removed')), load
    assert load['changes'] <= 4 and load['moveChanges'] == 2 and load['reverseChanges'] == 2, load
    assert load['appendChanges'] == 1 and load['removeChanges'] == 1, load
    assert page.evaluate('permutationTest()') is None
    print('PASS: 40 keyed permutations match the independent minimum-move oracle')
    print('PASS: 10,000 rows, stable metadata update and reorder',load)
    page.evaluate('URL.revokeObjectURL(src)')
    assert not errors, errors
    browser.close()
