"""Exercise the actual selector with synchronous host callbacks and layout shifts."""
from pathlib import Path
from playwright.sync_api import sync_playwright
from launch import launch_browser

root = Path(__file__).resolve().parents[2]
source = (root / 'src' / 'view-choice.js').read_text()

with sync_playwright() as playwright:
    browser = launch_browser(playwright)
    page = browser.new_page(viewport={'width': 700, 'height': 500})
    page.set_default_timeout(5000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.set_content('<main id="host"></main><button id="outside">Outside</button>')
    # Minimal deterministic geometry; the full player stylesheet and theme are
    # covered by choice.py. The native popover is real, not a mock.
    page.add_style_tag(content='''
        .audio-choice { display: inline-flex; position: relative; }
        .audio-choice__trigger { min-height: 32px; }
        .audio-choice__panel[popover] { position: fixed; inset: auto; margin: 0; }
        .audio-choice__panel { padding: 4px; max-height: var(--_audio-select-available-height, 300px); overflow: auto; }
        .audio-choice__option { min-height: 32px; padding: 4px; }
    ''')
    page.evaluate('''async source=>{
      const nativeRequest=window.requestAnimationFrame.bind(window);
      const nativeCancel=window.cancelAnimationFrame.bind(window);
      window.pendingFrames=new Set();window.frameRuns=0;
      window.requestAnimationFrame=callback=>{
        const id=nativeRequest(time=>{pendingFrames.delete(id);frameRuns++;callback(time);});
        pendingFrames.add(id);return id;
      };
      window.cancelAnimationFrame=id=>{pendingFrames.delete(id);nativeCancel(id);};
      window.createChoice=(await import(URL.createObjectURL(new Blob([source],{type:'text/javascript'})))).createChoice;
      window.options=[{value:'a',label:'Alpha'},{value:'b',label:'Beta'}];
      window.selected=[];
      window.make=()=>{
        const c=createChoice(document,'Selection',value=>{selected.push(value);c.update(options,value);});
        document.querySelector('#host').append(c.element);c.update(options,'a');return c;
      };
      window.reset=()=>{window.c?.destroy();window.c=make();};
      window.reset();
      window.panel=()=>c.element.querySelector('[role=listbox]');
      window.choiceClosed=()=>c.trigger.getAttribute('aria-expanded')==='false'&&!c.trigger.hasAttribute('aria-activedescendant')&&pendingFrames.size===0;
    }''', source)

    # The second primary press must not give native button-focus policy a
    # chance to close the popup before click toggles it. Verify the default
    # is canceled only while open, and verify an actual two-click sequence.
    for fallback in (False, True):
        page.evaluate('''fallback=>{
          const original=HTMLElement.prototype.showPopover;
          try{if(fallback)HTMLElement.prototype.showPopover=undefined;reset();}
          finally{HTMLElement.prototype.showPopover=original;}
        }''', fallback)
        control=page.get_by_role('combobox', name='Selection')
        assert page.evaluate("c.trigger.dispatchEvent(new MouseEvent('mousedown',{button:0,bubbles:true,cancelable:true}))")
        control.click()
        assert page.evaluate("c.trigger.getAttribute('aria-expanded')==='true'&&c.trigger.matches(':focus')")
        assert page.evaluate("!c.trigger.dispatchEvent(new MouseEvent('mousedown',{button:0,bubbles:true,cancelable:true}))")
        assert page.evaluate("c.trigger.dispatchEvent(new MouseEvent('mousedown',{button:2,bubbles:true,cancelable:true}))")
        control.click()
        assert page.evaluate('choiceClosed()&&selected.length===0')
        control.click()
        page.evaluate("document.querySelector('#outside').focus()")
        assert page.evaluate('choiceClosed()&&selected.length===0')
        page.evaluate('c.destroy()')
    page.evaluate('reset()')
    print('PASS: primary trigger activation preserves focus until click closes the menu')

    # Disabling the focused native button synchronously dispatches blur.
    # A host's newer controlled update during that dismissal owns every field,
    # not merely the selected option or enabled flag.
    for fallback in (False, True):
        page.evaluate('''fallback=>{
          const original=HTMLElement.prototype.showPopover;
          try{if(fallback)HTMLElement.prototype.showPopover=undefined;reset();}
          finally{HTMLElement.prototype.showPopover=original;}
          selected.length=0;
        }''', fallback)
        control=page.get_by_role('combobox', name='Selection')
        control.click();page.keyboard.press('End')
        assert page.evaluate("""()=>{
          c.update(options,'a');
          return c.trigger.getAttribute('aria-expanded')==='true'&&
            c.trigger.textContent==='Alpha'&&panel().querySelector('[data-active]').textContent==='Beta'&&
            panel().querySelector('[aria-selected=true]').textContent==='Alpha'&&selected.length===0;
        }"""), 'unchanged controlled update reset the open preview'
        result=page.evaluate("""async()=>{
          let callbacks=0;
          const latest=[{value:'x',label:'Xray'},{value:'y',label:'Yankee'}];
          c.trigger.addEventListener('blur',()=>{callbacks++;c.update(latest,'y',false)},{once:true});
          c.update(options,'b',true);
          // Some engines defer focus fixup until the next task. If necessary,
          // move native focus outside explicitly; the newer update must win
          // when blur is synchronous and when it is delivered later.
          if(callbacks===0){document.querySelector('#outside').focus();await new Promise(resolve=>setTimeout(resolve,0));}
          return {callbacks,label:c.trigger.textContent,disabled:c.trigger.disabled,
            options:[...panel().querySelectorAll('[role=option]')].map(e=>e.textContent),
            selected:panel().querySelector('[aria-selected=true]')?.textContent,
            closed:choiceClosed(),commits:[...selected]};
        }""")
        assert result=={'callbacks':1,'label':'Yankee','disabled':False,'options':['Xray','Yankee'],
            'selected':'Yankee','closed':True,'commits':[]}, (fallback,result)
        page.evaluate('c.destroy()')
    page.evaluate('reset()')
    if page.evaluate("typeof HTMLElement.prototype.showPopover==='function'"):
        page.get_by_role('combobox', name='Selection').click();page.keyboard.press('End')
        result=page.evaluate("""()=>{
          let callbacks=0;
          const latest=[{value:'x',label:'Xray'},{value:'y',label:'Yankee'}];
          panel().addEventListener('beforetoggle',e=>{
            if(e.newState==='closed'){callbacks++;c.update(latest,'y',false);}
          },{once:true});
          c.update(options,'b',true);
          return {callbacks,label:c.trigger.textContent,disabled:c.trigger.disabled,
            selected:panel().querySelector('[aria-selected=true]')?.textContent,
            closed:choiceClosed(),commits:[...selected]};
        }""")
        assert result=={'callbacks':1,'label':'Yankee','disabled':False,'selected':'Yankee',
            'closed':True,'commits':[]}, result
        page.evaluate('c.destroy();reset()')
    print('PASS: newer controlled value/options and enabled state win during native disable dismissal')

    if page.evaluate("typeof HTMLElement.prototype.showPopover==='function'"):
        # A host is allowed to cancel beforetoggle. A hidden panel may not
        # publish an expanded combobox or create an active descendant.
        # Check in the same JavaScript task, before the next animation frame
        # or observer notification could hide a transiently expanded state.
        assert page.evaluate("""()=>{
          const observer=new MutationObserver(()=>{});
          observer.observe(c.trigger,{attributes:true,attributeFilter:['aria-expanded','aria-activedescendant']});
          panel().addEventListener('beforetoggle',e=>{if(e.newState==='open')e.preventDefault()},{once:true});
          c.trigger.click();
          const records=observer.takeRecords();observer.disconnect();
          return choiceClosed()&&!panel().matches(':popover-open')&&records.length===0;
        }"""), 'canceled popover published an expanded state'
        assert page.evaluate("choiceClosed()&&!panel().matches(':popover-open')")
        page.evaluate('c.trigger.click()')
        assert page.evaluate("c.trigger.getAttribute('aria-expanded')==='true'&&panel().matches(':popover-open')")
        page.evaluate('c.close()')
        assert page.evaluate('choiceClosed()')

        # A canceled opening must not leave a typeahead prefix for the next one.
        assert page.evaluate("""()=>{
          reset();
          const type=key=>c.trigger.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
          panel().addEventListener('beforetoggle',e=>e.preventDefault(),{once:true});
          type('a');
          if(!choiceClosed())return false;
          type('b');
          return panel().querySelector('[data-active]')?.textContent==='Beta';
        }"""), 'canceled typeahead leaked into the next opening'
        page.evaluate('c.close()')

        # Destroy, disable and explicit close are all legal during host focus
        # or native beforetoggle callbacks. None may leak open-lifetime state.
        for action in ('destroy','disable','close'):
            page.evaluate('reset();document.querySelector("#outside").focus()')
            page.evaluate("action=>{c.trigger.addEventListener('focus',()=>{if(action==='destroy')c.destroy();else if(action==='disable')c.update(options,'a',true);else c.close()},{once:true});c.trigger.click()}", action)
            assert page.evaluate("choiceClosed()&&!panel().matches(':popover-open')")
        for action in ('destroy','disable','close'):
            page.evaluate('reset()')
            page.evaluate("action=>{panel().addEventListener('beforetoggle',e=>{if(e.newState!=='open')return;if(action==='destroy')c.destroy();else if(action==='disable')c.update(options,'a',true);else c.close()},{once:true});c.trigger.click()}", action)
            assert page.evaluate("choiceClosed()&&!panel().matches(':popover-open')"), action
        # A controlled update during keyboard opening also wins over typeahead.
        assert page.evaluate("""()=>{
          reset();
          panel().addEventListener('beforetoggle',()=>c.update(options,'b'),{once:true});
          c.trigger.dispatchEvent(new KeyboardEvent('keydown',{key:'a',bubbles:true,cancelable:true}));
          return panel().querySelector('[data-active]')?.textContent==='Beta';
        }"""), 'stale typeahead overrode the controlled selection'
        page.evaluate('c.close()')
        # Selection is controlled by the host. A synchronous value update
        # during opening must not leave the old choice highlighted.
        page.evaluate("reset();panel().addEventListener('beforetoggle',e=>{if(e.newState==='open')c.update(options,'b')},{once:true});c.trigger.click()")
        assert page.evaluate("panel().querySelector('[data-active]')===panel().querySelector('[aria-selected=true]')")
        page.keyboard.press('Enter')
        assert page.evaluate("choiceClosed()&&selected.length===0&&c.trigger.innerText==='Beta'")
        # A hidden popover can precede its asynchronous toggle notification.
        # Its stale active descendant must never commit a value.
        page.evaluate('reset();c.trigger.click()')
        page.keyboard.press('End')
        page.evaluate("panel().hidePopover();c.trigger.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))")
        assert page.evaluate('choiceClosed()&&selected.length===0')
        # A host may replace the options while the native close event runs.
        # Never publish a selection removed by that newer controlled update.
        page.evaluate('reset();c.trigger.click()')
        page.keyboard.press('End')
        page.evaluate("panel().addEventListener('beforetoggle',e=>{if(e.newState==='closed')c.update([options[0]],'a')},{once:true});c.trigger.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))")
        assert page.evaluate("choiceClosed()&&selected.length===0&&c.trigger.innerText==='Alpha'")
        # A position-only layout change does not resize the trigger. The open
        # panel must follow the anchor and stop tracking after dismissal.
        page.evaluate('reset();c.trigger.click()')
        assert page.evaluate("panel().matches(':popover-open')")
        page.evaluate("window.spacer=document.createElement('div');spacer.style.height='120px';c.element.before(spacer)")
        page.wait_for_function("Math.abs(panel().getBoundingClientRect().top-c.trigger.getBoundingClientRect().bottom-4)<1")
        assert page.evaluate('pendingFrames.size===1')
        page.evaluate('c.close();window.closedFrameRuns=frameRuns')
        page.wait_for_timeout(100)
        assert page.evaluate('choiceClosed()&&frameRuns===closedFrameRuns')
        page.evaluate('spacer.remove();c.trigger.click();c.destroy()')
        assert page.evaluate('choiceClosed()&&!c.trigger.isConnected')
        # A host may dismiss the panel and activate its trigger in the same
        # task, before the queued native toggle or next position frame.
        page.evaluate('reset();c.trigger.click()')
        page.keyboard.press('End')
        assert page.evaluate("""()=>{
          panel().hidePopover();
          if(panel().matches(':popover-open'))return false;
          c.trigger.click();
          return panel().matches(':popover-open')&&c.trigger.getAttribute('aria-expanded')==='true'&&
            panel().querySelector('[data-active]')?.textContent==='Alpha'&&selected.length===0;
        }"""), 'first activation after completed native dismissal did not reopen'
        page.evaluate('()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
        assert page.evaluate("panel().matches(':popover-open')&&c.trigger.matches(':focus')&&pendingFrames.size===1")
        page.keyboard.press('Escape')
        assert page.evaluate('choiceClosed()&&selected.length===0')
        # Reopening after an externally hidden popover leaves no stale state.
        page.evaluate('reset();c.trigger.click();panel().hidePopover()')
        page.wait_for_function('choiceClosed()')
        page.evaluate('c.trigger.click()')
        assert page.evaluate("panel().matches(':popover-open')")
        page.evaluate('c.destroy()')
        assert page.evaluate('choiceClosed()')
        print('PASS: canceled native open, reentrant focus/beforetoggle, controlled selection, anchor movement and frame cleanup')
    else:
        print('SKIP: native popover not supported in this engine')

    # Uninterrupted controlled selection must continue to work after all
    # cancellation cases, including the feature-detected inline fallback.
    page.evaluate('''()=>{const original=HTMLElement.prototype.showPopover;
        try{HTMLElement.prototype.showPopover=undefined;reset();}
        finally{HTMLElement.prototype.showPopover=original;}}''')
    page.get_by_role('combobox', name='Selection').click()
    page.keyboard.press('End')
    assert page.evaluate('selected.length===0')
    page.keyboard.press('Enter')
    assert page.evaluate("choiceClosed()&&selected.length===1&&selected[0]==='b'")
    page.evaluate('c.destroy()')
    # Each independently loaded module starts its own counter. Detached
    # controls mounted into a common closed shadow tree must still resolve
    # both ARIA references to their own panel and option.
    identifiers=page.evaluate('''async source=>{
      const urls=[0,1].map(()=>URL.createObjectURL(new Blob([source],{type:'text/javascript'})));
      const a=await import(urls[0]),b=await import(urls[1]);
      for(const url of urls)URL.revokeObjectURL(url);
      const host=document.createElement('div'),shadow=host.attachShadow({mode:'closed'});
      const selected=[],original=HTMLElement.prototype.showPopover;
      let first,second,third;
      try{
        // Exercise the same identifier contract in inline fallback without
        // depending on native popover focus behavior in a closed root.
        HTMLElement.prototype.showPopover=undefined;
        first=a.createChoice(document,'First',v=>selected.push(v));
        second=b.createChoice(document,'Second',v=>selected.push(v));
        third=a.createChoice(document,'Third',v=>selected.push(v));
      }finally{HTMLElement.prototype.showPopover=original;}
      const controls=[first,second,third];
      try{
        for(const c of controls)c.update(options,'a');
        for(const c of controls)shadow.append(c.element);
        document.body.append(host);
        const ids=[...shadow.querySelectorAll('[id]')].map(node=>node.id);
        const panels=controls.every(c=>shadow.getElementById(c.trigger.getAttribute('aria-controls'))===c.element.querySelector('[role=listbox]'));
        const descendants=[];
        for(const c of controls){
          c.trigger.click();
          const id=c.trigger.getAttribute('aria-activedescendant');
          descendants.push(id!==null&&shadow.getElementById(id)===c.element.querySelector('[data-active]'));
          c.close();
        }
        return {count:ids.length,unique:new Set(ids).size,panels,descendants,selected};
      }finally{for(const c of controls)c.destroy();host.remove();}
    }''',source)
    assert identifiers=={'count':9,'unique':9,'panels':True,'descendants':[True,True,True],'selected':[]}, identifiers
    print('PASS: independent module copies and detached controls have unique ARIA references in a closed shadow tree')
    assert not errors, errors
    print('PASS: normal controlled fallback selection and no uncaught errors')
    browser.close()
