"""Keep the active choice visible during menu placement without resetting manual scroll."""
from pathlib import Path
from playwright.sync_api import sync_playwright
from launch import launch_browser

ROOT = Path(__file__).resolve().parents[2]
SOURCE = (ROOT / 'src' / 'view-choice.js').read_text(encoding='utf-8')
CSS = (ROOT / 'src' / 'styles.css').read_text(encoding='utf-8')


def settle(page):
    page.evaluate('''()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))''')


def measure(page):
    return page.evaluate('''()=>{
      const p=panel.getBoundingClientRect(),a=panel.querySelector('[data-active]')?.getBoundingClientRect();
      const top=p.top+panel.clientTop,bottom=top+panel.clientHeight;
      return {scroll:panel.scrollTop,height:panel.clientHeight,left:p.left,
        visible:!!a&&a.top>=top-1&&a.bottom<=bottom+1,
        expanded:choice.trigger.getAttribute('aria-expanded'),
        active:panel.querySelector('[data-active]')?.textContent,
        focused:document.activeElement===choice.trigger};
    }''')


def mount(page, fallback=False, theme="standalone"):
    page.set_content('<main id="host" style="margin:20px auto;width:220px;display:flex;justify-content:end"></main>')
    page.add_style_tag(content='html{font-family:system-ui,sans-serif;color-scheme:light dark}')
    page.add_style_tag(content=CSS)
    page.evaluate('''async ({source,fallback,theme})=>{
      const url=URL.createObjectURL(new Blob([source],{type:'text/javascript'}));
      const {createChoice}=await import(url);URL.revokeObjectURL(url);
      const options=['0.5','0.75','1','1.25','1.5','1.75','2'].map(value=>({value,label:value+'×'}));
      window.commits=[];let choice;
      const original=HTMLElement.prototype.showPopover;
      try {
        if(fallback)HTMLElement.prototype.showPopover=undefined;
        choice=createChoice(document,'Speed',value=>{commits.push(value);choice.update(options,value);});
      } finally {HTMLElement.prototype.showPopover=original;}
      const host=document.querySelector('#host');
      if(theme!=='standalone'){host.className='audio-player';host.dataset.theme=theme;}
      host.append(choice.element);choice.update(options,'1');
      window.choice=choice;window.panel=choice.element.querySelector('[role=listbox]');
    }''', {'source':SOURCE,'fallback':fallback,'theme':theme})


with sync_playwright() as playwright:
    browser=launch_browser(playwright)
    page=browser.new_page(viewport={'width':320,'height':500})
    page.set_default_timeout(5000)
    errors=[];page.on('pageerror',lambda error:errors.append(str(error)))
    assert page.evaluate("typeof HTMLElement.prototype.showPopover==='function'"), 'Native popover required for placement regression'
    for scheme, theme in (('light','standalone'),('dark','standalone'),('light','light'),('dark','dark')):
        page.emulate_media(color_scheme=scheme)
        page.set_viewport_size({'width':320,'height':500})
        mount(page,theme=theme)
        control=page.get_by_role('combobox',name='Speed')
        control.click();page.keyboard.press('End');settle(page)
        before=measure(page)
        assert before['visible'] and before['active']=='2×' and before['focused'], before
        page.set_viewport_size({'width':320,'height':220});settle(page)
        shrunk=measure(page)
        assert shrunk['height']<before['height'], (before,shrunk)
        assert shrunk['visible'] and shrunk['scroll']>0 and shrunk['expanded']=='true', shrunk
        assert page.evaluate('commits.length===0') and shrunk['focused']
        # A positioning pass must not clamp the scroll offset while measuring
        # a temporarily larger natural height.
        page.evaluate("document.querySelector('#host').style.transform='translateX(-1px)'");settle(page)
        moved=measure(page)
        assert abs(moved['left']-shrunk['left']+1)<1, (shrunk,moved)
        assert moved['visible'] and abs(moved['scroll']-shrunk['scroll'])<=1, (shrunk,moved)
        # Users may deliberately scroll away from the active option to look
        # at other values. Repositioning may not snap back to that option.
        page.keyboard.press('Home')
        page.evaluate('panel.scrollTop=panel.scrollHeight');settle(page)
        manual=measure(page)
        assert not manual['visible'] and manual['scroll']>0, manual
        page.evaluate("document.querySelector('#host').style.transform='translateX(-2px)'");settle(page)
        moved_manual=measure(page)
        assert not moved_manual['visible'] and abs(moved_manual['scroll']-manual['scroll'])<=1, (manual,moved_manual)
        # Keyboard navigation can intentionally reveal the active option again.
        page.keyboard.press('End');settle(page)
        assert measure(page)['visible']
        # Changes to a host theme's maximum popup height also need to preserve
        # a previously visible active option without committing it.
        page.evaluate("document.querySelector('#host').style.setProperty('--audio-select-max-height','80px')");settle(page)
        capped=measure(page)
        assert capped['height']<=81 and capped['visible'] and capped['focused'], capped
        assert page.evaluate('commits.length===0')
        page.keyboard.press('Enter')
        assert control.get_attribute('aria-expanded')=='false' and control.inner_text()=='2×'
        assert page.evaluate('commits.join(",")==="2"')
        page.evaluate('choice.destroy()')
    # Fallback layout is handled by CSS, but changes to its scrollport must
    # preserve the same active-option visibility and manual-scroll contract.
    for scheme in ('light','dark'):
        page.emulate_media(color_scheme=scheme)
        page.set_viewport_size({'width':320,'height':500});mount(page,True,theme=scheme)
        page.evaluate('''()=>{
          const Native=window.ResizeObserver;window.originalResizeObserver=Native;
          window.trackedResizeObservers=new Set();
          window.ResizeObserver=class extends Native {
            observe(target){super.observe(target);trackedResizeObservers.add(this);}
            disconnect(){super.disconnect();trackedResizeObservers.delete(this);}
          };
        }''')
        control=page.get_by_role('combobox',name='Speed')
        control.click();page.keyboard.press('End');settle(page)
        before=measure(page)
        assert before['visible'] and before['focused'], before
        assert page.evaluate('trackedResizeObservers.size===1')
        assert page.evaluate("panel.style.position==='' && panel.style.top==='' && panel.style.left===''")
        page.evaluate("document.querySelector('#host').style.setProperty('--audio-select-max-height','80px')");settle(page)
        capped=measure(page)
        assert capped['height']<=81 and capped['visible'] and capped['focused'], capped
        # When the user has scrolled away from a keyboard-active option,
        # subsequent height changes must not snap back to it.
        page.keyboard.press('Home');page.evaluate('panel.scrollTop=panel.scrollHeight');settle(page)
        manual=measure(page)
        assert not manual['visible'] and manual['scroll']>0, manual
        page.evaluate("document.querySelector('#host').style.setProperty('--audio-select-max-height','100px')");settle(page)
        resized=measure(page)
        assert not resized['visible'] and resized['scroll']>0 and resized['focused'], resized
        page.keyboard.press('End');settle(page)
        assert measure(page)['visible'],measure(page)
        assert page.evaluate('commits.length===0')
        page.keyboard.press('Escape')
        assert page.evaluate('commits.length===0 && choice.trigger.getAttribute("aria-expanded")==="false"')
        assert page.evaluate('trackedResizeObservers.size===0')
        control.click();settle(page)
        assert page.evaluate('trackedResizeObservers.size===1')
        page.evaluate('choice.destroy()')
        assert page.evaluate('trackedResizeObservers.size===0')
        page.evaluate('()=>{window.ResizeObserver=originalResizeObserver;}')
    assert not errors,errors
    print('PASS: native popup resize, anchor movement, manual scroll, theme height and fallback keyboard scroll')
    browser.close()
