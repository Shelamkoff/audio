"""An open choice must not outlive its visible anchor in an embedded scroller."""
from pathlib import Path
from playwright.sync_api import sync_playwright
from launch import launch_browser

source = (Path(__file__).resolve().parents[2] / 'src' / 'view-choice.js').read_text()
with sync_playwright() as playwright:
    browser = launch_browser(playwright)
    page = browser.new_page(viewport={'width': 700, 'height': 500})
    page.set_default_timeout(4000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.set_content('<div style="height:150px"></div><div id="scroll" style="height:70px;width:220px;overflow:auto"><div id="host"></div><div style="height:300px"></div></div>')
    page.add_style_tag(content='''
        .audio-choice { display: inline-flex; position: relative; }
        .audio-choice__trigger, .audio-choice__option { min-height: 32px; }
        .audio-choice__panel { position: absolute; inset-block-start: 100%; padding: 4px; background: white; }
        .audio-choice__panel[popover] { position: fixed; inset: auto; margin: 0; }
    ''')
    page.evaluate('''async source=>{
        const nativeObserver=window.IntersectionObserver;
        window.observers=new Set();window.selected=[];
        if(nativeObserver)window.IntersectionObserver=class extends nativeObserver {
            observe(target){super.observe(target);observers.add(this);}
            disconnect(){super.disconnect();observers.delete(this);}
        };
        const {createChoice}=await import(URL.createObjectURL(new Blob([source],{type:'text/javascript'})));
        const options=[{value:'a',label:'Alpha'},{value:'b',label:'Beta'}];
        window.mount=fallback=>{
            window.c?.destroy();document.querySelector('#scroll').scrollTop=0;
            const original=HTMLElement.prototype.showPopover;
            try {
                if(fallback)HTMLElement.prototype.showPopover=undefined;
                const c=createChoice(document,'Selection',v=>{selected.push(v);c.update(options,v);});
                document.querySelector('#host').append(c.element);c.update(options,'a');window.c=c;
            } finally {HTMLElement.prototype.showPopover=original;}
        };
        window.panel=()=>c.element.querySelector('[role=listbox]');
        window.opened=()=>c.trigger.getAttribute('aria-expanded')==='true';
    }''', source)
    if not page.evaluate("typeof IntersectionObserver==='function'"):
        print('SKIP: browser lacks IntersectionObserver');browser.close();raise SystemExit(0)
    for fallback in (False, True):
        page.evaluate('mount', fallback)
        page.get_by_role('combobox', name='Selection').click()
        assert page.evaluate('opened()')
        page.keyboard.press('End')
        # Partially clipped is still visible; completely clipped is not.
        page.evaluate("document.querySelector('#scroll').scrollTop=8")
        page.wait_for_timeout(150)
        assert page.evaluate('opened()')
        # At exactly the clipping edge the IntersectionObserver specification
        # still permits isIntersecting=true with zero intersection area.
        page.evaluate("document.querySelector('#scroll').scrollTop=32")
        # The anchor is still inside the viewport, but outside its scroller.
        assert page.evaluate('c.trigger.getBoundingClientRect().top>0')
        page.wait_for_function('!opened()')
        assert page.evaluate("selected.length===0&&!c.trigger.hasAttribute('aria-activedescendant')&&observers.size===0")
        assert page.evaluate("panel().hasAttribute('popover')?!panel().matches(':popover-open'):panel().hidden")
        # A visible anchor can open again and explicitly close or select.
        page.evaluate("document.querySelector('#scroll').scrollTop=0")
        page.get_by_role('combobox', name='Selection').click()
        page.wait_for_timeout(100)
        assert page.evaluate('opened()&&observers.size===1')
        page.keyboard.press('Escape')
        assert page.evaluate('!opened()&&observers.size===0')
        page.get_by_role('combobox', name='Selection').click()
        page.wait_for_timeout(100)
        page.evaluate('c.destroy()')
        assert page.evaluate('!opened()&&observers.size===0')
    assert not errors, errors
    print('PASS: clipped anchor dismissal, partial visibility, controlled value, observer teardown and fallback')
    browser.close()
