"""Curated Chromium mutation gate for view and custom-choice contracts.

Each mutation runs independently in a temporary copy. This does not claim an
exhaustive mutation score or visual/accessibility certification.
"""
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
VIEW = 'view_lifecycle.py'
CHOICE = 'choice_lifecycle.py'
VISIBILITY = 'choice_visibility.py'
INTEGRATION = 'integration_contract.py'
STYLE = 'choice_style.py'
SCROLL = 'choice_scroll.py'
SCALE = 'choice_scale.py'
SIGNAL = 'audio_signal.py'
SCRUB_MOVE = 'scrub_move.py'
MUTANTS = (
    (SCRUB_MOVE, 'view.js', 'preview a host-consumed active pointer movement',
     "    if(event.defaultPrevented)return;\n    try{gesture.session.preview(pointerTime(event));}catch(error){finishGesture(false);onError(error);}",
     "    try{gesture.session.preview(pointerTime(event));}catch(error){finishGesture(false);onError(error);}"),
    (SCRUB_MOVE, 'view.js', 'skip consumed primary-button chord release before canceling',
     "    if(gesture.trackButtons && (event.buttons&1)===0){finishGesture(false);return;}\n    if(event.defaultPrevented)return;",
     "    if(event.defaultPrevented)return;\n    if(gesture.trackButtons && (event.buttons&1)===0){finishGesture(false);return;}"),
    (SIGNAL, 'player.js', 'leave the decoded audio signal playing during scrub',
     'const resume=this.#scrub?.resume ?? this.#intent;\n    this.#cancel(); media.pause();',
     'const resume=this.#scrub?.resume ?? this.#intent;\n    this.#cancel();'),
    (VIEW, 'view.js', 'disable a valid native range when duration is unknown',
     "available && !state.isLive && range!==undefined && range.end>range.start && state.status!=='error'",
     "available && !state.isLive && state.duration!==null && range!==undefined && range.end>range.start && state.status!=='error'"),
    (VIEW, 'view.js', 'associate internal range controls with the host form',
     "node.setAttribute('form','');", ''),
    (CHOICE, 'view-choice.js', 'reuse the same choice ID namespace across module copies',
     "panel.id='audio-choice-'+choiceNamespace(doc)+'-'+(++nextId);", "panel.id='audio-choice-'+(++nextId);"),
    (VIEW, 'view.js', 'read document focus instead of shadow focus',
     'const focused=treeFocus(), documentFocus=doc.activeElement;',
     'const focused=doc.activeElement, documentFocus=doc.activeElement;'),
    (VIEW, 'view.js', 'ignore changed focus in enclosing roots and during row edits',
     'if(lost&&outerLost&&enclosingLost&&!redirected) {', 'if(lost&&outerLost) {'),
    (VIEW, 'view.js', 'ignore a focusable shadow host selected during a row edit',
     'if(lost&&outerLost&&enclosingLost&&!redirected) {', 'if(lost&&outerLost&&enclosingLost) {'),
    (VIEW, 'view.js', 'retain temporary playlist focus capture after a row edit',
     "for(const root of focusRoots)root.removeEventListener('focusin',rememberFocus,true);", ''),
    (VIEW, 'view.js', 'restore playlist focus across an explicit document focus change',
     "if (focusedId && hadDocumentFocus && doc.hasFocus() && !disposed && state.status!=='destroyed') {",
     "if (focusedId && !disposed && state.status!=='destroyed') {"),
    (VIEW, 'view.js', 'focus the disabled play button after removing the last row',
     '(play.disabled?rate.trigger:play)', 'play'),
    (VIEW, 'view.js', 'leave the orphaned scrub session active',
     'if(disposed)void session.cancel().catch(()=>{});else run(()=>session.cancel());', ''),
    (VIEW, 'view.js', 'begin scrub after focus callback destroys the view',
     'if(startingScrub||!canStartScrub())return null;', 'if(startingScrub)return null;'),
    (VIEW, 'view.js', 'do not cancel an active gesture on view destruction',
     'if(old)void old.session.cancel().catch(()=>{});', ''),
    (VIEW, 'view.js', 'rewrite unchanged text at every preview',
     'if(node.textContent!==value)node.textContent=value;', 'node.textContent=value;'),
    (VIEW, 'view.js', 'allow native range to compete with managed pointer gestures',
     "seek.style.pointerEvents='none';", ''),
    (VIEW, 'view.js', 'recompute unchanged buffer geometry on every preview',
     'if(!priorBuffer||priorBuffer.ranges!==state.buffered||priorBuffer.duration!==state.duration||\n      priorBuffer.minimum!==minimum||priorBuffer.maximum!==maximum||\n      priorBuffer.canSeek!==canSeek||priorBuffer.useWave!==useWave){', 'if(true){'),
    (VIEW, 'view.js', 'ignore changed buffered ranges',
     '||priorBuffer.ranges!==state.buffered', ''),
    (VIEW, 'view.js', 'ignore changed timeline minimum for buffer geometry',
     'priorBuffer.minimum!==minimum||', ''),
    (VIEW, 'view.js', 'ignore changed timeline maximum for buffer geometry',
     '||priorBuffer.maximum!==maximum', ''),
    (VIEW, 'view.js', 'ignore changed duration for buffer geometry',
     '||priorBuffer.duration!==state.duration', ''),
    (VIEW, 'view.js', 'ignore waveform and progress transitions for buffer geometry',
     '||priorBuffer.useWave!==useWave', ''),
    (VIEW, 'view.js', 'read static shuffle attributes on every preview',
     "if(previousState?.shuffle!==state.shuffle)setAttribute(shuffle,'aria-pressed',String(state.shuffle));",
     "setAttribute(shuffle,'aria-pressed',String(state.shuffle));"),
    (VIEW, 'view.js', 'read unchanged selected row on every preview',
     'if(selectedId!==null&&(selectionChanged||playingChanged||previousState?.duration!==state.duration))syncRow(selectedId,true,playing,state.duration);',
     'if(selectedId!==null)syncRow(selectedId,true,playing,state.duration);'),
    (VIEW, 'view.js', 'ignore changed mute state',
     'if(previousState?.muted!==state.muted){', 'if(previousState===null){'),
    (VIEW, 'view.js', 'inspect all retained row metadata on each playlist edit',
     "if(row.track===null || (row.track.title||text.untitled)!==name || (row.track.artist||'')!==artist)", 'if(true)'),
    (VIEW, 'view.js', 'leave a successful no-op direct seek unsynchronized',
     'if(!disposed&&player.state===before)update(before);', ''),
    (VIEW, 'view.js', 'do not synchronize the shared seek position',
     'const actualSeek=syncSeek(seekValue,minimum,maximum);', 'const actualSeek=seek.valueAsNumber;'),
    (VIEW, 'view-graphics.js', 'rebuild waveform for equal sample values',
     'const changed=peaks!==current && (peaks===undefined||current===undefined||peaks.length!==current.length||peaks.some((peak,i)=>peak!==current?.[i]));',
     'const changed=peaks!==current;'),
    (VIEW, 'view-graphics.js', 'ignore changed samples with unchanged array length',
     '||peaks.some((peak,i)=>peak!==current?.[i])', ''),
    (INTEGRATION, 'view.js', 'replay a reported native playback rejection as a generic action error',
     'disposed || isReportedPlaybackFailure(error) ||', 'disposed ||'),
    (INTEGRATION, 'view.js', 'round arbitrary native volume to a one-percent grid',
     "volume.step='any';", "volume.step='0.01';"),
    (INTEGRATION, 'view.js', 'write the unchanged volume input on every publication',
     'syncVolume(state.volume,0,1);fillRange(volume,state.volume);', 'volume.value=String(state.volume);fillRange(volume,state.volume);'),
    (INTEGRATION, 'view.js', 'skip rollback of a rejected volume action when the snapshot has not changed',
     'syncVolume(state.volume,0,1);fillRange(volume,state.volume);',
     'if(previousState?.volume!==state.volume)syncVolume(state.volume,0,1);fillRange(volume,state.volume);'),
    (INTEGRATION, 'view.js', 'repeat a range assignment that already produced its native representation',
     'if(target===requested&&current===effective&&minimum===lastMinimum&&maximum===lastMaximum)return current;', ''),
    (INTEGRATION, 'view.js', 'leave the user input unsynchronized after a successful quantized no-op',
     'if(!disposed){const actual=player.state.volume;syncVolume(actual,0,1);fillRange(volume,actual);}', ''),
    (INTEGRATION, 'view.js', 'resolve artwork against the view document instead of the controller',
     'const url=showArtwork?state.currentArtwork:null;',
     'const url=showArtwork&&track?.artwork?new URL(track.artwork,doc.baseURI).href:null;'),
    (INTEGRATION, 'view.js', 'ignore artwork-only rebasing when the track identity survives',
     'if (url!==artworkUrl) { artworkUrl=url;',
     'if (url!==artworkUrl && previousState?.currentTrack!==track) { artworkUrl=url;'),
    (CHOICE, 'view-choice.js', 'allow native primary press to blur the open trigger',
     "if(opened&&event.button===0)event.preventDefault();", ''),
    (CHOICE, 'view-choice.js', 'expand ARIA after native opening is canceled',
     "if(openingCancelled||!canOpen()||!trigger.matches(':focus')||(topLayer&&!panel.matches(':popover-open')))return;",
     "if(openingCancelled||!canOpen()||!trigger.matches(':focus'))return;"),
    (CHOICE, 'view-choice.js', 'commit a choice removed during native close',
     'if(choice&&startingRevision===revision&&choice.value!==value&&!disposed&&!trigger.disabled)',
     'if(choice&&choice.value!==value&&!disposed&&!trigger.disabled)'),
    (CHOICE, 'view-choice.js', 'leave the positioning callback queued on close',
     'if(positionFrame!==null)win?.cancelAnimationFrame(positionFrame);', ''),
    (VISIBILITY, 'view-choice.js', 'retain the visibility observer after close',
     'visibilityObserver?.disconnect();visibilityObserver=null;', 'visibilityObserver=null;'),
    (SCROLL, 'view-choice.js', 'skip resize observation for the inline fallback',
     'if(win?.ResizeObserver){observer=new win.ResizeObserver(place);',
     'if(topLayer&&win?.ResizeObserver){observer=new win.ResizeObserver(place);'),
    (SCROLL, 'view-choice.js', 'retain resize observer after close',
     'observer?.disconnect();observer=null;', 'observer=null;'),
    (SCROLL, 'view-choice.js', 'override deliberate manual scroll during placement',
     'if(keepActiveVisible&&activeNode)reveal(activeNode);', 'if(activeNode)reveal(activeNode);'),
    (SCALE, 'view-choice.js', 'use visual rectangles for keyboard scroll',
     "    const top=node.offsetTop,bottom=top+node.offsetHeight;\n    const scrollTop=panel.scrollTop,height=panel.clientHeight;\n    if(top<scrollTop||node.offsetHeight>height)panel.scrollTop=top;\n    else if(bottom>scrollTop+height)panel.scrollTop=bottom-height;", "    const nr=node.getBoundingClientRect(),top=panel.getBoundingClientRect().top+panel.clientTop;\n    const height=panel.clientHeight;\n    if(nr.top<top||nr.height>height)panel.scrollTop+=nr.top-top;\n    else if(nr.bottom>top+height)panel.scrollTop+=nr.bottom-top-height;"),
    (SCALE, 'view-choice.js', 'use visual rectangles for active option visibility',
     "    const keepActiveVisible=activeNode!==undefined&&previousHeight>0&&\n      activeNode.offsetTop>=panel.scrollTop-1&&activeNode.offsetTop+activeNode.offsetHeight<=panel.scrollTop+previousHeight+1;", "    const panelTop=panel.getBoundingClientRect().top+panel.clientTop;\n    const activeRect=activeNode?.getBoundingClientRect();\n    const keepActiveVisible=activeRect!==undefined&&previousHeight>0&&activeRect.top>=panelTop-1&&activeRect.bottom<=panelTop+previousHeight+1;"),
    (SCALE, 'view-choice.js', 'ignore CSS zoom in top-layer placement',
     'const zoom=panelZoom();', 'const zoom=1;'),
    (SCALE, 'view-choice.js', 'ignore content-box sizing when measuring zoom',
     "if(style&&style.boxSizing==='content-box')", 'if(false)'),
    (SCALE, 'view-choice.js', 'ignore measured zoom when native property is absent',
     'return Number.isFinite(ratio)&&ratio>0?ratio:1;', 'return 1;'),
    (SCROLL, 'view-choice.js', 'restore temporary full viewport cap',
     "      panel.style.setProperty('--_audio-select-available-height',Math.max(above,below)/zoom+'px');",
     "      panel.style.setProperty('--_audio-select-available-height',Math.max(0,bottom-top-margin*2)/zoom+'px');\n      panel.getBoundingClientRect();\n      panel.style.setProperty('--_audio-select-available-height',Math.max(above,below)/zoom+'px');"),
    (SCROLL, 'view-choice.js', 'ignore host height cap when selecting side',
     'const upward=height>below&&above>below;', 'const upward=above>below;'),
    (SCROLL, 'view-choice.js', 'leave active option clipped after resize',
     'if(keepActiveVisible&&activeNode)reveal(activeNode);', ''),
    (STYLE, 'styles.css', 'restore inset border on active option',
     '.audio-choice__option[data-active] { background:',
     '.audio-choice__option[data-active] { box-shadow: inset 0 -2px 0 currentColor; background:'),
    (STYLE, 'styles.css', 'remove contrast-bearing active fill',
     'background: var(--audio-select-active-bg, var(--audio-accent, var(--_audio-accent, CanvasText)));',
     'background: transparent;'),
    (STYLE, 'styles.css', 'make selected check invisible against active fill',
     '.audio-choice__option[data-active] .audio-choice__check { color: currentColor; }', ''),
)


def run(workspace, scenario):
    try:
        return subprocess.run(
            [sys.executable, str(workspace / 'test' / 'browser' / scenario)],
            cwd=workspace, capture_output=True, text=True, timeout=45,
            env={**os.environ, 'AUDIO_BROWSER': 'chromium'},
        )
    except subprocess.TimeoutExpired:
        return None


def main():
    # The native popover/visibility assertions are part of the gate. Do not
    # silently accept a baseline that skipped them due to missing APIs.
    with tempfile.TemporaryDirectory(prefix='audio-dom-mutation-') as directory:
        workspace = Path(directory)
        shutil.copytree(ROOT / 'src', workspace / 'src')
        target = workspace / 'test' / 'browser'
        target.mkdir(parents=True)
        for name in ('launch.py', VIEW, CHOICE, VISIBILITY, INTEGRATION, STYLE, SCROLL, SCALE, SIGNAL, SCRUB_MOVE):
            shutil.copyfile(ROOT / 'test' / 'browser' / name, target / name)
        for scenario in (VIEW, CHOICE, VISIBILITY, INTEGRATION, STYLE, SCROLL, SCALE, SIGNAL, SCRUB_MOVE):
            result = run(workspace, scenario)
            if result is None or result.returncode or 'SKIP:' in result.stdout:
                print('Baseline must pass without skips: ' + scenario, file=sys.stderr)
                if result is not None:
                    print(result.stdout + result.stderr, file=sys.stderr)
                return 1
        print('Baseline passed. Running ' + str(len(MUTANTS)) + ' independent DOM mutants.', flush=True)
        killed = survived = invalid = 0
        for scenario, filename, label, old, new in MUTANTS:
            path = workspace / 'src' / filename
            source = path.read_text(encoding='utf-8')
            if old == new or source.count(old) != 1:
                invalid += 1
                print('INVALID ' + filename + ': ' + label, flush=True)
                continue
            path.write_text(source.replace(old, new, 1), encoding='utf-8')
            try:
                result = run(workspace, scenario)
            finally:
                path.write_text(source, encoding='utf-8')
            # Count an actual assertion failure, not a syntax/import error,
            # skipped scenario, browser startup failure or runner timeout.
            if (result is not None and result.returncode == 1 and
                    'SKIP:' not in result.stdout and
                    re.search(r'^AssertionError(?::|$)', result.stderr, re.MULTILINE)):
                killed += 1
                print('KILLED ' + filename + ': ' + label, flush=True)
            elif result is not None and result.returncode == 0 and 'SKIP:' not in result.stdout:
                survived += 1
                print('SURVIVED ' + filename + ': ' + label, flush=True)
            else:
                invalid += 1
                print('INCONCLUSIVE ' + filename + ': ' + label, flush=True)
                if result is not None:
                    print((result.stdout + result.stderr)[-1800:], flush=True)
        print(f'Curated DOM mutants: {killed} killed, {survived} survived, {invalid} inconclusive/invalid, {len(MUTANTS)} total.')
        return int(killed != len(MUTANTS))


if __name__ == '__main__':
    sys.exit(main())
