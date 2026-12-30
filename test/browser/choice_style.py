"""Borderless option states using the actual selector and shipped stylesheet."""
import os
from base64 import b64encode
from pathlib import Path
from playwright.sync_api import sync_playwright
from launch import launch_browser

ROOT = Path(__file__).resolve().parents[2]
SOURCE = (ROOT / 'src' / 'view-choice.js').read_text(encoding='utf-8')
CSS = (ROOT / 'src' / 'styles.css').read_text(encoding='utf-8')


def mount(page, theme, fallback=False, custom=False):
    page.set_content('<button id="before">Before</button><main id="host" style="width:min(300px,100%);margin:24px auto"></main>')
    page.add_style_tag(content='html{font-family:system-ui,sans-serif;color-scheme:light dark}body{margin:0;background:Canvas;color:CanvasText}')
    page.add_style_tag(content=CSS)
    page.evaluate('''async ({source,theme,fallback,custom})=>{
      const url=URL.createObjectURL(new Blob([source],{type:'text/javascript'}));
      const {createChoice}=await import(url);URL.revokeObjectURL(url);
      const host=document.querySelector('#host');
      host.className=theme==='standalone'?'':'audio-player';host.dataset.theme=theme;
      host.style.display='flex';host.style.justifyContent='flex-end';
      if(custom){
        host.style.setProperty('--audio-select-active-bg','#006a60');
        host.style.setProperty('--audio-select-active-text','#ffffff');
        host.style.setProperty('--audio-select-selected-bg','#f0f3f5');
      }
      const options=[.5,.75,1,1.25,1.5,1.75,2].map(value=>({value:String(value),label:value+'×'}));
      window.selected='1';window.commits=[];
      const original=HTMLElement.prototype.showPopover;
      let choice;
      try{
        if(fallback)HTMLElement.prototype.showPopover=undefined;
        choice=createChoice(document,'Playback speed',value=>{
          selected=value;commits.push(value);choice.update(options,value);
        });
      }finally{HTMLElement.prototype.showPopover=original;}
      host.append(choice.element);choice.update(options,selected);window.choice=choice;
      window.readStyle=node=>{
        const style=getComputedStyle(node),check=node.querySelector('.audio-choice__check');
        // Resolve CSS color functions and system colors to actual sRGB bytes.
        const ctx=document.createElement('canvas').getContext('2d');
        function color(value){ctx.clearRect(0,0,1,1);ctx.fillStyle=value;ctx.fillRect(0,0,1,1);return Array.from(ctx.getImageData(0,0,1,1).data);}
        return {border:[style.borderTopWidth,style.borderRightWidth,style.borderBottomWidth,style.borderLeftWidth],outline:style.outlineStyle,shadow:style.boxShadow,bg:color(style.backgroundColor),fg:color(style.color),check:check?getComputedStyle(check).visibility:null,checkColor:check?color(getComputedStyle(check).color):null};
      };
    }''', {'source': SOURCE, 'theme': theme, 'fallback': fallback, 'custom': custom})


def composite(foreground, background):
    alpha = foreground[3] / 255
    return [foreground[i] * alpha + background[i] * (1 - alpha) for i in range(3)]


def contrast(a, b):
    def lum(rgb):
        channels = [v / 255 for v in rgb[:3]]
        return sum(w * (v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4)
                   for w, v in zip((.2126, .7152, .0722), channels))
    x, y = sorted((lum(a), lum(b)))
    return (y + .05) / (x + .05)


def borderless(style):
    assert style['border'] == ['0px'] * 4 and style['outline'] == 'none' and style['shadow'] == 'none', style


def exercise(page, theme, fallback=False, custom=False, forced=False):
    mount(page, theme, fallback, custom)
    control = page.get_by_role('combobox', name='Playback speed')
    popup = page.get_by_role('listbox', name='Playback speed')
    control.click()
    assert control.get_attribute('aria-expanded') == 'true'
    panel = popup.evaluate('(e)=>readStyle(e)')
    if not forced:
        assert panel['border'] == ['0px'] * 4, panel
    active = popup.locator('[data-active]')
    selected = popup.locator('[aria-selected=true]')
    assert active.inner_text() == selected.inner_text() == '1×'
    active_style = active.evaluate('(e)=>readStyle(e)')
    borderless(active_style)
    assert active_style['check'] == 'visible'
    assert panel['bg'][3] == 255, panel
    active_bg = composite(active_style['bg'], panel['bg'])
    active_contrast = contrast(active_bg, composite(active_style['fg'], active_bg))
    assert active_contrast >= 4.5, active_style
    assert contrast(active_bg, composite(active_style['checkColor'], active_bg)) >= 3, active_style
    assert contrast(active_bg, panel['bg']) >= 3, (active_style,panel)
    if custom and not forced:
        assert active_style['bg'] == [0,106,96,255] and active_style['fg'] == [255,255,255,255]
    # Pointer hover is not selection. The active option must stay distinct.
    hover = popup.get_by_role('option', name='0.5×', exact=True)
    hover.hover()
    borderless(hover.evaluate('(e)=>readStyle(e)'))
    assert active.inner_text() == selected.inner_text() == '1×'
    page.keyboard.press('ArrowDown')
    assert active.inner_text() == '1.25×' and selected.inner_text() == '1×'
    assert control.get_attribute('aria-activedescendant') == active.get_attribute('id')
    a, s = active.evaluate('(e)=>readStyle(e)'), selected.evaluate('(e)=>readStyle(e)')
    borderless(a); borderless(s)
    assert s['check'] == 'visible' and a['check'] == 'hidden'
    assert a['bg'] != s['bg'], (a,s)
    selected_bg = composite(s['bg'], panel['bg'])
    preview_bg = composite(a['bg'], panel['bg'])
    assert contrast(selected_bg, composite(s['fg'], selected_bg)) >= 4.5, s
    assert contrast(selected_bg, composite(s['checkColor'], selected_bg)) >= 3, s
    assert contrast(preview_bg, composite(a['fg'], preview_bg)) >= 4.5, a
    assert page.evaluate('selected==="1" && commits.length===0 && document.activeElement===choice.trigger')
    if custom and not forced:
        assert s['bg'] == [240,243,245,255], s
    page.keyboard.press('Escape')
    assert control.get_attribute('aria-expanded') == 'false' and page.evaluate('commits.length===0')
    # Keyboard focus on the closed trigger is still visible; option borders
    # must not be used as a substitute for the combobox focus indicator.
    page.locator('#before').focus();page.keyboard.press('Tab')
    assert page.evaluate('document.activeElement===choice.trigger')
    focused = control.evaluate('(e)=>readStyle(e)')
    assert focused['shadow'] != 'none' or focused['outline'] != 'none', focused
    page.keyboard.press('Enter');page.keyboard.press('End');page.keyboard.press('Enter')
    assert control.get_attribute('aria-expanded') == 'false' and control.inner_text() == '2×'
    assert page.evaluate('commits.length===1 && commits[0]==="2"')
    control.click();popup.get_by_role('option', name='0.75×', exact=True).click()
    assert control.inner_text() == '0.75×' and control.get_attribute('aria-expanded') == 'false'
    assert page.evaluate('commits.join(",")==="2,0.75"')
    page.evaluate('choice.destroy()')
    assert page.locator('.audio-choice').count() == 0
    return round(active_contrast, 2)


def glyph_ink(page, glyph):
    # Read the painted mark, not its element box (which also includes the
    # transparent half of the rotated square). No stored screenshots needed.
    png = b64encode(glyph.screenshot()).decode('ascii')
    return page.evaluate("""async png => {
      const image = new Image(); image.src = 'data:image/png;base64,' + png;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width; canvas.height = image.height;
      const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let left = image.width, top = image.height, right = -1, bottom = -1;
      for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
        const i = (y * image.width + x) * 4;
        if (data[i] > 175 && data[i + 1] < 105 && data[i + 2] > 175) {
          left = Math.min(left,x); top = Math.min(top,y);
          right = Math.max(right,x); bottom = Math.max(bottom,y);
        }
      }
      return [right - left + 1, bottom - top + 1];
    }""", png)


def directional_glyphs(browser):
    page = browser.new_page(viewport={'width': 320, 'height': 500}, device_scale_factor=3)
    try:
        for direction in ('ltr', 'rtl'):
            mount(page, 'light')
            page.evaluate("d => document.documentElement.dir = d", direction)
            page.add_style_tag(content='.audio-choice__check,.audio-choice__arrow{color:#f0f!important}')
            control = page.get_by_role('combobox', name='Playback speed')
            arrow = control.locator('.audio-choice__arrow')
            closed = glyph_ink(page, arrow)
            control.click()
            opened = glyph_ink(page, arrow)
            check = glyph_ink(page, page.get_by_role('option', selected=True).locator('.audio-choice__check'))
            # The down/up chevrons and selection tick are all wider than tall;
            # RTL mirrors their placement, not these non-directional symbols.
            for mark, (width, height) in zip(('closed', 'open', 'check'), (closed, opened, check)):
                assert width > height > 0, (direction, mark, width, height)
            page.evaluate('choice.destroy()')
    finally:
        page.close()


with sync_playwright() as playwright:
    browser = launch_browser(playwright)
    directional_glyphs(browser)
    page = browser.new_page(viewport={'width':320,'height':500})
    page.set_default_timeout(5000)
    errors=[];page.on('pageerror', lambda error: errors.append(str(error)))
    results=[]
    for scheme in ('light','dark'):
        page.emulate_media(color_scheme=scheme)
        for fallback in (False,True):
            for theme in (scheme,'auto','standalone'):
                results.append((scheme,theme,fallback,exercise(page,theme,fallback)))
    page.emulate_media(color_scheme='light')
    results.append(('custom','light',False,exercise(page,'light',custom=True)))
    # Engines with forced-colors support should retain a system-colored fill
    # for the active option; high-contrast panel/trigger borders are allowed.
    if os.environ.get('AUDIO_BROWSER','chromium')=='chromium':
        page.emulate_media(forced_colors='active')
        assert page.evaluate("matchMedia('(forced-colors: active)').matches")
        results.append(('forced-colors','light',False,exercise(page,'light',forced=True)))
    assert not errors, errors
    print('PASS: borderless option states, selected/active distinction, contrast, keyboard and pointer:',results)
    browser.close()
