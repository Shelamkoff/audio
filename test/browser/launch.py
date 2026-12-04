"""Select a Playwright engine explicitly; no silent fallback to Chromium."""
import os


def launch_browser(playwright):
    engine = os.environ.get('AUDIO_BROWSER', 'chromium')
    if engine not in ('chromium', 'firefox', 'webkit'):
        raise ValueError(f'Unsupported AUDIO_BROWSER: {engine}')
    mode = os.environ.get('AUDIO_BROWSER_MODE', 'headless')
    if mode not in ('headless', 'headed'):
        raise ValueError(f'Unsupported AUDIO_BROWSER_MODE: {mode}')
    options = {'headless': mode == 'headless'}
    if engine == 'chromium':
        options['args'] = ['--autoplay-policy=user-gesture-required']
        if os.environ.get('CHROMIUM_PATH'):
            options['executable_path'] = os.environ['CHROMIUM_PATH']
    return getattr(playwright, engine).launch(**options)
