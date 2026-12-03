"""Selector geometry and keyboard scrolling under transformed/zoomed editor containers."""
from pathlib import Path
from playwright.sync_api import sync_playwright
from launch import launch_browser

ROOT = Path(__file__).resolve().parents[2]
SOURCE = (ROOT / 'src' / 'view-choice.js').read_text(encoding='utf-8')
CSS = (ROOT / 'src' / 'styles.css').read_text(encoding='utf-8')


def settle(page):
    page.evaluate('''()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))''')


def mount(page, fallback, theme, property_name, scale, legacy=False, content_box=False):
    page.set_content('<main id="host" class="audio-player" style="width:140px;margin:20px auto;display:flex;justify-content:end;transform-origin:top left"></main>')
    page.add_style_tag(content='html{font-family:system-ui,sans-serif;color-scheme:light dark}')
    page.add_style_tag(content=CSS)
    if content_box:
        page.add_style_tag(content='.audio-choice__panel{box-sizing:content-box!important;padding:4px 11px!important;border:2px solid transparent!important}')
    page.evaluate('''async ({source,fallback,theme,propertyName,scale,legacy})=>{
      const url=URL.createObjectURL(new Blob([source],{type:'text/javascript'}));
      const {createChoice}=await import(url);URL.revokeObjectURL(url);
      const host=document.querySelector('#host');host.dataset.theme=theme;
      host.style.setProperty(propertyName,propertyName==='transform'?'scale('+scale+')':String(scale));
      host.style.setProperty('--audio-select-max-height','100px');
      if(legacy)Object.defineProperty(Element.prototype,'currentCSSZoom',{configurable:true,get:()=>undefined});
      const options=['0.5','0.75','1','1.25','1.5','1.75','2'].map(value=>({value,label:value+'×'}));
      window.commits=[];let choice;
      const original=HTMLElement.prototype.showPopover;
      try{
        if(fallback)HTMLElement.prototype.showPopover=undefined;
        choice=createChoice(document,'Speed',value=>{commits.push(value);choice.update(options,value);});
      }finally{HTMLElement.prototype.showPopover=original;}
      host.append(choice.element);choice.update(options,'1');
      window.choice=choice;window.panel=choice.element.querySelector('[role=listbox]');
    }''', {'source':SOURCE,'fallback':fallback,'theme':theme,'propertyName':property_name,'scale':scale,'legacy':legacy})


def measure(page):
    return page.evaluate('''()=>{
      const p=panel.getBoundingClientRect(),t=choice.trigger.getBoundingClientRect(),a=panel.querySelector('[data-active]');
      const r=a.getBoundingClientRect();
      const factor=p.height/panel.offsetHeight;
      const top=p.top+panel.clientTop*factor,bottom=top+panel.clientHeight*factor;
      return {visible:r.top>=top-1.5&&r.bottom<=bottom+1.5,
        scroll:panel.scrollTop,active:a.textContent,focus:document.activeElement===choice.trigger,
        expanded:choice.trigger.getAttribute('aria-expanded'),panel:p.toJSON(),trigger:t.toJSON()};
    }''')


def exercise(browser, fallback, theme, property_name, scale, legacy=False, content_box=False):
    page=browser.new_page(viewport={'width':320,'height':500},color_scheme=theme)
    page.set_default_timeout(5000)
    errors=[];page.on('pageerror',lambda error:errors.append(str(error)))
    try:
        mount(page,fallback,theme,property_name,scale,legacy,content_box)
        control=page.get_by_role('combobox',name='Speed')
        control.click();page.keyboard.press('End');settle(page)
        end=measure(page)
        assert end['active']=='2×' and end['visible'] and end['focus'] and end['scroll']>0,end
        assert page.evaluate('commits.length===0')
        if not fallback:
            p,t=end['panel'],end['trigger']
            assert p['left']>=5 and p['right']<=315 and p['top']>=5 and p['bottom']<=495,end
            assert abs(p['right']-t['right'])<=1.5 and abs(p['top']-t['bottom']-4)<=1.5,end
        # Shrink an already-open scrollport. A previously visible active
        # choice stays visible even when the editor uses visual scaling.
        page.evaluate("document.querySelector('#host').style.setProperty('--audio-select-max-height','72px')");settle(page)
        shrunk=measure(page)
        assert shrunk['visible'] and shrunk['focus'] and shrunk['active']=='2×',shrunk
        # Deliberately scroll away. A resize must not snap back to End.
        page.evaluate('panel.scrollTop=0');settle(page)
        manual=measure(page)
        assert not manual['visible'],manual
        page.evaluate("document.querySelector('#host').style.setProperty('--audio-select-max-height','100px')");settle(page)
        moved=measure(page)
        assert not moved['visible'] and moved['scroll']<=1.5,moved
        page.keyboard.press('Home');settle(page)
        first=measure(page)
        assert first['visible'] and first['active']=='0.5×' and first['focus'],first
        page.keyboard.press('End');settle(page)
        assert measure(page)['visible'],measure(page)
        page.keyboard.press('Enter')
        assert control.get_attribute('aria-expanded')=='false' and control.inner_text()=='2×'
        assert page.evaluate('commits.join(",")==="2"')
        page.evaluate('choice.destroy()')
        assert not errors,errors
    finally:
        page.close()


with sync_playwright() as playwright:
    browser=launch_browser(playwright)
    count=0
    for theme in ('light','dark'):
        for fallback in (False,True):
            for property_name,scale in (('transform',.4),('transform',.6),('zoom',.6),('zoom',1.5),('zoom',2)):
                exercise(browser,fallback,theme,property_name,scale);count+=1
    # Exercise the measured fallback for a browser lacking currentCSSZoom.
    for scale in (.6,2):
        exercise(browser,False,'dark','zoom',scale,legacy=True);count+=1
    # Hosts may set content-box sizing, even when currentCSSZoom is absent.
    for scale in (.6,1,2):
        exercise(browser,False,'dark','zoom',scale,legacy=True,content_box=True);count+=1
    print(f'PASS: {count} scaled selector configurations, visible active choices, manual scroll and viewport placement')
    browser.close()
