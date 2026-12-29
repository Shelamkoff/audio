"""Custom selection contract, overlay ownership, density and theme checks."""
import os
import re
from pathlib import Path
from playwright.sync_api import sync_playwright
from launch import launch_browser
from choice_helpers import choose_theme

root = Path(__file__).resolve().parents[2]
files = {name: (root / 'src' / name).read_text() for name in (
    'waveform.js', 'playlist.js', 'playback-order.js', 'player.js', 'waveform-loader.js', 'index.js', 'view-graphics.js', 'view-choice.js', 'view.js'
)}
html = (root / 'demo' / 'index.html').read_text()
html = re.sub(r'<link rel="stylesheet"[^>]+>', '', html)
html = re.sub(r'<script type="module"[^>]+></script>', '', html)


def mount(page):
    page.set_content(html)
    page.add_style_tag(content=(root / 'src' / 'styles.css').read_text())
    page.add_style_tag(content=(root / 'demo' / 'demo.css').read_text())
    page.evaluate(r'''async ({files, demo}) => {
      const mediaPrototype=HTMLMediaElement.prototype;
      const currentTime=Object.getOwnPropertyDescriptor(mediaPrototype,'currentTime');
      window.writes=[];window.plays=0;
      Object.defineProperty(mediaPrototype,'currentTime',{...currentTime,set(value){writes.push({value,paused:this.paused});return currentTime.set.call(this,value);}});
      const nativePlay=mediaPrototype.play;
      mediaPrototype.play=function(){window.nativeMedia=this;plays++;return nativePlay.call(this);};
      const urls = {};
      for (const [name, source] of Object.entries(files)) {
        const linked=source.replace(/(from ['"])\.\/(.*?)['"]/g,(_,prefix,dependency)=>prefix+urls[dependency]+"'");
        urls[name]=URL.createObjectURL(new Blob([linked],{type:'text/javascript'}));
      }
      const linked=demo.replace(/(from ['"])\.\.\/src\/(.*?)['"]/g,(_,prefix,dependency)=>prefix+urls[dependency]+"'");
      const moduleUrl=URL.createObjectURL(new Blob([linked+'\nexport {player,views};'],{type:'text/javascript'}));
      const {player,views}=await import(moduleUrl);window.player=player;window.views=views;window.createChoice=(await import(urls['view-choice.js'])).createChoice;
    }''', {'files':files, 'demo':(root / 'demo' / 'demo.js').read_text()})
    page.wait_for_function("player.state.status==='ready' && document.querySelector('#compact [data-timeline=waveform]')")


with sync_playwright() as playwright:
    browser=launch_browser(playwright)
    page=browser.new_page(viewport={'width':900,'height':1000},color_scheme='dark')
    page.set_default_timeout(6000)
    errors=[];page.on('pageerror',lambda error:errors.append(str(error)))
    mount(page)
    compact=page.locator('#compact');standard=page.locator('#standard');expanded=page.locator('#expanded')
    def rate(view):return view.get_by_role('combobox',name='Playback speed')
    def popup(view):return view.get_by_role('listbox',name='Playback speed')
    def selected(view):return popup(view).locator('[aria-selected=true]')
    def opened(control):return control.get_attribute('aria-expanded')=='true'
    def option_label(option):
        value=option.locator(':scope > span:first-child')
        assert value.is_visible()
        return value.inner_text()
    def active_label(view):return option_label(popup(view).locator('[data-active]'))
    def display_label(control):
        value=control.locator('.audio-choice__value')
        assert value.is_visible()
        return value.inner_text()
    r=rate(compact)
    seek=compact.get_by_role('slider',name='Seek')
    assert seek.is_enabled()
    # Host shortcuts and IME navigation must never begin a preview or open a list.
    for target,key in ((r,'ArrowDown'),(seek,'ArrowRight')):
        for mode in ('canceled','composition','legacy'):
            result=target.evaluate('''(control,{key,mode})=>{
              const event=new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,
                isComposing:mode==='composition'});
              if(mode==='legacy')Object.defineProperty(event,'keyCode',{value:229});
              if(mode==='canceled')event.preventDefault();
              control.dispatchEvent(event);
              return [event.defaultPrevented,player.state.scrubTime,control.getAttribute('aria-expanded')==='true'];
            }''',{'key':key,'mode':mode})
            assert result==[mode=='canceled',None,False],(key,mode,result)
    assert page.locator('select').count()==0
    assert page.evaluate('new Set([...document.querySelectorAll("[role=listbox]")].map(e=>e.id)).size===4')
    assert page.evaluate('player.state.playbackRate===1'), page.evaluate('player.state.playbackRate')
    assert display_label(r)=='1×', r.evaluate('e=>({text:e.innerText,html:e.innerHTML})')
    r.focus();page.keyboard.press('Enter');assert opened(r)
    assert active_label(compact)=='1×', popup(compact).locator('[data-active]').evaluate('e=>({text:e.innerText,html:e.innerHTML})')
    assert option_label(selected(compact))=='1×'
    assert r.evaluate('(e)=>document.activeElement===e')
    page.keyboard.press('ArrowDown');assert active_label(compact)=='1.25×'
    assert page.evaluate('player.state.playbackRate')==1
    page.keyboard.press('Escape');assert not opened(r);assert page.evaluate('player.state.playbackRate')==1
    assert r.evaluate('(e)=>document.activeElement===e')
    page.keyboard.press('End');assert active_label(compact)=='2×'
    page.keyboard.press('Enter');assert not opened(r);assert page.evaluate('player.state.playbackRate')==2
    for view in (compact,standard,expanded):assert display_label(rate(view))=='2×'
    r.click();page.keyboard.press('Home');assert active_label(compact)=='0.5×'
    page.keyboard.press('Tab');assert not opened(r);assert page.evaluate('player.state.playbackRate')==.5
    assert not r.evaluate('(e)=>document.activeElement===e')
    r.focus();page.keyboard.press('1');page.keyboard.press('.');page.keyboard.press('7');assert active_label(compact)=='1.75×'
    page.keyboard.press('Enter');assert page.evaluate('player.state.playbackRate')==1.75
    # Some layouts use Shift to produce a printable digit. The character,
    # not US-layout physical-key assumptions, determines typeahead.
    for key in ('ArrowDown','Enter',' '):
        assert r.evaluate("(e,key)=>e.dispatchEvent(new KeyboardEvent('keydown',{key,shiftKey:true,bubbles:true,cancelable:true}))",key)
        assert not opened(r)
    assert r.evaluate("e=>!e.dispatchEvent(new KeyboardEvent('keydown',{key:'2',shiftKey:true,bubbles:true,cancelable:true}))")
    assert opened(r) and active_label(compact)=='2×'
    assert page.evaluate('player.state.playbackRate')==1.75
    page.keyboard.press('Escape');assert not opened(r)
    # A pointer outside cancels the tentative value, and another view can open.
    r.click();page.keyboard.press('Home');rate(standard).click()
    assert not opened(r) and opened(rate(standard))
    assert page.evaluate('player.state.playbackRate')==1.75
    popup(standard).get_by_role('option',name='1.25×',exact=True).click()
    assert page.evaluate('player.state.playbackRate')==1.25
    assert display_label(r)=='1.25×'
    # External rate changes must be reflected even while the menu is open.
    r.click();page.evaluate('player.setPlaybackRate(1.333)')
    assert opened(r) and option_label(selected(compact))=='1.333×' and active_label(compact)=='1.333×'
    page.evaluate('player.setPlaybackRate(1)')
    assert option_label(selected(compact))=='1×' and popup(compact).get_by_role('option',name='1.333×',exact=True).count()==0
    page.evaluate("window.optionNode=document.querySelector('#compact [role=option]');player.setMuted(true)")
    assert page.evaluate("optionNode===document.querySelector('#compact [role=option]')")
    r.click();assert not opened(r)
    r.click();r.blur();assert not opened(r)
    # Unrelated host popover is not closed by the selector's manual popover.
    if page.evaluate("typeof HTMLElement.prototype.showPopover==='function'"):
        page.evaluate("window.hostPop=document.createElement('div');hostPop.setAttribute('popover','manual');hostPop.textContent='host';document.body.append(hostPop);hostPop.showPopover()")
        r.click();assert page.evaluate("hostPop.matches(':popover-open')")
        page.evaluate('hostPop.hidePopover();hostPop.remove()');r.click()
        # Top-layer rendering must escape an overflow-clipped parent and keep its inherited colors.
        page.evaluate("document.querySelector('#compact').style.overflow='hidden';document.querySelector('#compact').style.setProperty('--audio-select-panel-bg','#273c3a')")
        r.click();panel=popup(compact)
        assert panel.evaluate("(e)=>e.matches(':popover-open')")
        assert panel.evaluate('(e)=>getComputedStyle(e).backgroundColor')=='rgb(39, 60, 58)'
        assert panel.bounding_box()['y']+panel.bounding_box()['height']>compact.bounding_box()['y']+compact.bounding_box()['height']
        panel.get_by_role('option',name='2×',exact=True).click();assert page.evaluate('player.state.playbackRate')==2
        page.evaluate("document.querySelector('#compact').style.overflow='';document.querySelector('#compact').style.removeProperty('--audio-select-panel-bg')")
    # A host may cap menu height, and keyboard navigation must scroll options.
    page.evaluate("document.querySelector('#compact').style.setProperty('--audio-select-max-height','100px')")
    r.click();assert popup(compact).bounding_box()['height']<=101
    page.keyboard.press('End');assert active_label(compact)=='2×'
    assert popup(compact).evaluate('(e)=>e.scrollTop>0')
    page.keyboard.press('Escape')
    page.evaluate("document.querySelector('#compact').style.removeProperty('--audio-select-max-height')")
    # Closed shadow roots hide inner nodes from document-level composedPath.
    page.evaluate("""(()=>{const host=document.createElement('div');document.body.append(host);const shadow=host.attachShadow({mode:'closed'});const style=document.createElement('style');style.textContent=document.querySelector('style').textContent;shadow.append(style);const sibling=document.createElement('button');sibling.textContent='Other';shadow.append(sibling);const c=createChoice(document,'Shadow selection',value=>{window.shadowValue=value;c.update([{value:'a',label:'A'},{value:'b',label:'B'}],value);});shadow.append(c.element);c.update([{value:'a',label:'A'},{value:'b',label:'B'}],'a');window.shadowChoice=c;window.shadowHost=host;window.shadowSibling=sibling;})()""")
    page.evaluate('shadowChoice.trigger.scrollIntoView({block:"center"});shadowChoice.trigger.click()');assert page.evaluate('shadowChoice.trigger.getAttribute("aria-expanded")==="true"')
    shadow_option=page.evaluate("""(()=>{const r=shadowChoice.element.querySelectorAll('[role=option]')[1].getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()""")
    page.mouse.click(shadow_option['x'],shadow_option['y']);assert page.evaluate('shadowValue')=='b'
    page.evaluate('shadowChoice.trigger.click()');page.evaluate('shadowSibling.focus()')
    assert page.evaluate('shadowChoice.trigger.getAttribute("aria-expanded")==="false"')
    page.evaluate('shadowChoice.destroy();shadowHost.remove();window.scrollTo(0,0)')
    # Feature detection fallback has the same selection semantics.
    page.evaluate("""(()=>{const original=HTMLElement.prototype.showPopover;try{HTMLElement.prototype.showPopover=undefined;const c=createChoice(document,'Fallback',value=>{window.fallbackValue=value;c.update([{value:'a',label:'A'},{value:'b',label:'B'}],value);});document.querySelector('#theme').append(c.element);c.update([{value:'a',label:'A'},{value:'b',label:'B'}],'a');window.fallbackChoice=c;}finally{HTMLElement.prototype.showPopover=original;}})()""")
    fallback=page.get_by_role('combobox',name='Fallback',exact=True);fallback.click();assert opened(fallback)
    page.get_by_role('listbox',name='Fallback').get_by_role('option',name='B',exact=True).click()
    assert page.evaluate('fallbackValue')=='b' and not opened(fallback)
    page.evaluate('fallbackChoice.destroy()')
    # Tight viewport: open near its bottom and ensure all content is reachable.
    page.set_viewport_size({'width':320,'height':320});r.scroll_into_view_if_needed();r.click()
    box=popup(compact).bounding_box()
    assert box['x']>=-1 and box['y']>=-1 and box['x']+box['width']<=321 and box['y']+box['height']<=321, box
    page.keyboard.press('Home');page.keyboard.press('Enter');assert page.evaluate('player.state.playbackRate')==.5
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
    # Desktop density and standard target sizes remain controlled by tokens.
    page.set_viewport_size({'width':900,'height':1100});page.evaluate('window.scrollTo(0,0)')
    heights=[view.locator('.audio-player').bounding_box()['height'] for view in (compact,standard,expanded)]
    assert heights[0]<=90 and heights[1]<=180 and heights[2]<=360, heights
    assert r.bounding_box()['height']>=32
    assert compact.locator('.audio-player__button--primary').bounding_box()['height']>=44
    choose_theme(page,'light');r.click()
    assert popup(compact).evaluate('(e)=>getComputedStyle(e).backgroundColor')=='rgb(255, 255, 255)'
    assert popup(compact).evaluate('(e)=>getComputedStyle(e).color')=='rgb(32, 35, 41)'
    if os.environ.get('AUDIO_MENU_SCREENSHOT'):page.screenshot(path=os.environ['AUDIO_MENU_SCREENSHOT'],full_page=True)
    # Destroying the owner closes the menu and leaves no popup node behind.
    page.evaluate('views[0].destroy()');assert compact.locator('.audio-choice__panel').count()==0
    rate(standard).click();page.evaluate('player.destroy()')
    assert not opened(rate(standard)) and rate(standard).is_disabled()
    page.evaluate('views[1].destroy();views[2].destroy()')
    assert not errors,errors
    print('PASS: custom selection, keyboard, typeahead, cancellation, external value, top layer, density, theme, disposal', heights)
    touch=browser.new_page(viewport={'width':360,'height':800},has_touch=True,is_mobile=True if os.environ.get('AUDIO_BROWSER','chromium')=='chromium' else False)
    touch.set_default_timeout(6000);mount(touch)
    control=rate(touch.locator('#compact'));control.tap();assert opened(control)
    touch.locator('#compact').get_by_role('option',name='1.5×',exact=True).tap();assert touch.evaluate('player.state.playbackRate')==1.5
    assert not opened(control)
    touch.evaluate('views.forEach(v=>v.destroy());player.destroy()');browser.close()
    print('PASS: touch selection')
