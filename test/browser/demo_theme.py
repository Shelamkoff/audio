"""Demo palette and live theme selection, independent of media readiness."""
import re
from pathlib import Path
from playwright.sync_api import sync_playwright
from launch import launch_browser
from choice_helpers import choose_theme

root = Path(__file__).resolve().parents[2]
files = {name: (root / 'src' / name).read_text() for name in (
    'waveform.js', 'playlist.js', 'playback-order.js', 'player.js',
    'waveform-loader.js', 'index.js', 'view-graphics.js', 'view-choice.js', 'view.js'
)}
html = (root / 'demo' / 'index.html').read_text()
html = re.sub(r'<link rel="stylesheet"[^>]+>', '', html)
html = re.sub(r'<script type="module"[^>]+></script>', '', html)

with sync_playwright() as playwright:
    browser = launch_browser(playwright)
    page = browser.new_page(viewport={'width': 900, 'height': 850}, color_scheme='dark')
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.set_content(html)
    page.add_style_tag(content=(root / 'src' / 'styles.css').read_text())
    page.add_style_tag(content=(root / 'demo' / 'demo.css').read_text())
    page.evaluate(r'''async ({files, demo}) => {
      const urls = {};
      for (const [name, source] of Object.entries(files)) {
        const linked = source.replace(/(from ['"])\.\/(.*?)['"]/g, (_, prefix, dependency) => prefix + urls[dependency] + "'");
        urls[name] = URL.createObjectURL(new Blob([linked], {type:'text/javascript'}));
      }
      const linked=demo.replace(/(from ['"])\.\.\/src\/(.*?)['"]/g, (_, prefix, dependency)=>prefix+urls[dependency]+"'");
      await import(URL.createObjectURL(new Blob([linked], {type:'text/javascript'})));
    }''', {'files':files, 'demo':(root / 'demo' / 'demo.js').read_text()})

    def assert_palette(scheme):
        expected = {
            'light': ['light', 'rgb(245, 246, 248)', 'rgb(32, 35, 41)', 'rgb(232, 235, 239)', 'rgb(255, 255, 255)'],
            'dark': ['dark', 'rgb(21, 23, 26)', 'rgb(243, 244, 246)', 'rgb(41, 44, 50)', 'rgb(28, 30, 34)']
        }[scheme]
        actual = page.evaluate("""() => {
          const style = node => getComputedStyle(document.querySelector(node));
          return [style('html').colorScheme, style('body').backgroundColor, style('body').color,
            style('#theme .audio-choice__trigger').backgroundColor, style('#compact .audio-player').backgroundColor];
        }""")
        assert actual == expected, (scheme, actual)
        control = page.get_by_role('combobox', name='Theme', exact=True)
        control.click()
        panel = page.locator('#theme .audio-choice__panel')
        assert panel.evaluate('(e)=>getComputedStyle(e).backgroundColor') == expected[1]
        assert panel.evaluate('(e)=>getComputedStyle(e).color') == expected[2]
        page.keyboard.press('Escape')

    # Explicit selection wins over the platform, including when the system
    # preference changes while the explicit selection is active.
    assert_palette('dark')
    choose_theme(page, 'light')
    assert_palette('light')
    page.emulate_media(color_scheme='light')
    assert_palette('light')
    choose_theme(page, 'dark')
    assert_palette('dark')
    choose_theme(page, 'auto')
    assert_palette('light')
    page.emulate_media(color_scheme='dark')
    assert_palette('dark')
    choose_theme(page, 'light')
    assert_palette('light')
    choose_theme(page, 'dark')
    assert_palette('dark')
    assert not errors, errors
    browser.close()
    print('PASS: explicit and automatic demo palettes, standalone theme control and independent player colors')
