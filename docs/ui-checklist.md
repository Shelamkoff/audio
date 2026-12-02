# Player interaction and visual acceptance

The player uses a shared native media controller. The layout, theme and timeline are independent. This checklist covers the user-reported waveform/seek defects and component-level UX, not full WCAG certification.

## Interaction contract

- `player.beginScrub()` creates an exclusive `ScrubSession`, pauses native playback immediately and remembers its previous play intent. `preview(seconds)` clamps and publishes `state.scrubTime` without writing native `currentTime`. Every view uses that preview; `state.currentTime` remains the real media time.
- `commit()` performs one native seek and resumes only if playback was intended before the gesture and the target is not the end of the recording. `cancel()` performs no seek and restores the previous intent. Pointer cancellation, lost capture, Escape, loss of focus and view disposal cancel. A paused track remains paused after commit or cancellation. Pointer capture permits release outside the control.
- Explicit play, pause, stop, seek, track/source replacement, successful navigation, fatal errors, loss of the seekable range and destruction invalidate an old session. A newer session takes ownership and inherits the initial play intent. Metadata updates of the same selected source do not invalidate it. If seekable windows move, the preview is re-clamped; if the DOM control can no longer represent the range, its gesture is canceled. Stale handles report `active === false`; their methods have no effect. Media errors still surface through the existing controller. No promise of seamless decoding after a single seek on every device is made.
- Keyboard and assistive-technology input retain native range semantics. Home/End, arrows (5 seconds) and Page Up/Down (10%) use a preview until the last held seek key is released; key autorepeat does not issue native seeks. Escape and focus loss cancel the preview. Assistive input events outside a gesture seek directly. A keyboard-only underline replaces the waveform focus rectangle; forced-colors mode retains visible system focus. Click/tap is an alternative to dragging.

## Visual criteria and proof

| Criterion | Acceptance | Evidence |
| --- | --- | --- |
| Alignment | Play button and waveform/seek rail centerlines coincide, within 0.75 CSS px | `test/browser/scrub.py`, measured boxes |
| Targets | Default play and seek hit area at least 44 CSS px; playlist rows at least 56 CSS px | browser geometry assertions |
| Spacing | 4/8/12/16 px component spacing; compact desktop row, narrower layouts reflow | stylesheet and screenshots |
| Borders | No default outer borders, playlist row separators or pointer focus rectangle; host can opt into a border | computed styles and browser pointer tests |
| Progress | Custom 6 px rail, 14 px thumb, active/buffered/remaining colors; volume 4 px/12 px. Pointer mapping uses the actual painted rail, including host-customized thumb dimensions | CSS and rendered screenshots |
| Playlist | Stable keyed rows, play/pause icon, current row surface and stronger title weight, current known duration only | browser interaction and source |
| Theme | Explicit light/dark/system, actual demo canvas/text contrast, CSS token inheritance, individual view overrides | waveform and scrub browser tests |
| Content fit | 320, 360, 480, 900 and 1200 px, 200% root text size with long title, no horizontal overflow | browser tests |
| Focus | Keyboard cue visible, pointer focus unboxed, retained row focus across edits | browser tests |
| Audio | 25 pointer movements or held-key autorepeat while paused, zero native seek writes; one paused write on release, resume once unless target is the end | instrumented actual HTMLMediaElement in browser |
| Recovery | Escape, external selection, paused click, touch tap and stale sessions | controller and browser tests |

Use `python test/browser/scrub.py` with the selected Playwright browser. Set `AUDIO_DARK_SCREENSHOT` and `AUDIO_LIGHT_SCREENSHOT` to capture rendered evidence. Browser tests instrument native media calls, but they do not record or measure audible distortion. Screen-reader checks, physical mobile Safari testing and a full WCAG audit are separate acceptance work.
