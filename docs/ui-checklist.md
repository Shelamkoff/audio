# Player interaction and visual acceptance

The player uses a shared native media controller. The layout, theme and timeline are independent. This checklist covers the user-reported waveform/seek defects and component-level UX, not full WCAG certification.

## Interaction contract

- `player.beginScrub()` creates an exclusive `ScrubSession`, pauses native playback immediately and remembers its previous play intent. `preview(seconds)` clamps and publishes `state.scrubTime` without writing native `currentTime`. Every view uses that preview; `state.currentTime` remains the real media time.
- `commit()` performs one native seek and resumes only if playback was intended before the gesture and the target is not the end of the recording. `cancel()` performs no seek and restores the previous intent. Pointer cancellation, lost capture, Escape, loss of focus and view disposal cancel. A paused track remains paused after commit or cancellation. Pointer capture permits release outside the control.
- Explicit play, pause, stop, seek, track/source replacement, successful navigation, fatal errors, loss of the seekable range and destruction invalidate an old session. A newer session takes ownership and inherits the initial play intent. Metadata updates of the same selected source do not invalidate it. If seekable windows move, the preview is re-clamped before every state publication, even before the native progress event. Loss of all seekable ranges or a native failure before preview, commit or cancel invalidates the transaction without seeking or resuming; if the DOM control can no longer represent the range, its gesture is canceled. Stale handles report `active === false`; their methods have no effect. Media errors still surface through the existing controller. No promise of seamless decoding after a single seek on every device is made.
- The seek area owns pointer hit testing and capture; the focusable native range is excluded from pointer hit testing to prevent native touch defaults from issuing duplicate seeks. Keyboard and assistive-technology input retain native range semantics. Home/End, arrows (5 seconds) and Page Up/Down (10%) use a preview until the last held seek key is released; key autorepeat does not issue native seeks. Escape and focus loss cancel the preview. Assistive input events outside a gesture seek directly. A keyboard-only underline replaces the waveform focus rectangle; forced-colors mode retains visible system focus. Click/tap is an alternative to dragging.

## Visual criteria and proof

| Criterion | Acceptance | Evidence |
| --- | --- | --- |
| Alignment | Play button and waveform/seek rail centerlines coincide, within 0.75 CSS px | `test/browser/scrub.py`, measured boxes |
| Targets | Default play and seek hit area at least 44 CSS px; playlist rows at least 44 CSS px; secondary controls at least 32 CSS px (40 on coarse pointer) | browser geometry assertions |
| Spacing | 2/4/6/8/10/12 px component spacing; 10 × 12 px default padding; compact desktop row, narrow layouts combine metadata and utilities | stylesheet and screenshots |
| Borders | No default outer borders, playlist row separators or pointer focus rectangle; host can opt into a border | computed styles and browser pointer tests |
| Progress | Custom 6 px rail, 14 px thumb, active/buffered/remaining colors; volume 4 px/12 px. Pointer mapping uses the actual painted rail, including host-customized thumb dimensions | CSS and rendered screenshots |
| Playlist | Stable keyed rows, 44 px minimum height, play/pause icon, current row surface and stronger title weight, current known duration only | browser interaction and source |
| Theme | Explicit light/dark/system, actual demo canvas/text contrast, CSS token inheritance, individual view overrides | waveform and scrub browser tests |
| Content fit | 320, 360, 480, 900 and 1200 px, 200% root text size with long title, no horizontal overflow | browser tests |
| Focus | Keyboard cue visible, pointer focus unboxed, retained row focus across edits | browser tests |
| Audio | 25 pointer movements or held-key autorepeat while paused, zero native seek writes; one paused write on release, resume once unless target is the end | instrumented actual HTMLMediaElement in browser |
| Recovery | Escape, external selection, paused click, touch tap and stale sessions | controller and browser tests |

Use `python test/browser/scrub.py` with the selected Playwright browser. Set `AUDIO_DARK_SCREENSHOT` and `AUDIO_LIGHT_SCREENSHOT` to capture rendered evidence. Browser tests instrument native media calls, but they do not record or measure audible distortion. Screen-reader checks, physical mobile Safari testing and a full WCAG audit are separate acceptance work.

## Custom selectors and density

Playback speed and the demo theme use the same controlled select-only combobox. The value comes from the controller, not an optimistic internal selection. Arrow/Home/End/Page keys and typeahead navigate without changing playback; Enter, Space, Tab or a click select. Escape, an outside pointer, focus leaving by means other than Tab, window blur, and teardown dismiss without changing the value. The selected option and highlighted option are distinguishable; focus stays on the combobox. IDs are unique. Only an open selector subscribes to document/shadow-root dismissal, viewport changes and resize observation. The top-layer popup also monitors anchor geometry during its open lifetime, without writing styles on unchanged frames. Closing and destruction release the frame callback, observers and open-lifetime listeners. Native opening must actually succeed before ARIA expands; host cancellation, removal, disable and destruction during focus or beforetoggle are safe. A synchronous controlled value or options update during opening takes precedence over a stale highlighted index. Native dismissal and newer controlled updates during closing cannot commit stale choices. The popup uses a manual Popover top layer where supported, avoiding clipped ancestors without moving the themed subtree. Engines without Popover use a positioned inline fallback (which can be clipped by an overflow-hidden ancestor).

- Default dimensions: 10px × 12px player padding, 8px group gap, 2px row gap, 32px waveform, 44px main control, 32px secondary control (40px on coarse pointer), 44px playlist row. These are configurable CSS defaults, not mandatory minimum WCAG sizes.
- Desktop maximum heights in the three-track demo at 900px viewport: compact 90px, standard 180px, playlist 360px. Assert alignment and content fit at narrow widths and enlarged text separately.
- Menu theme tokens: `--audio-select-bg`, `--audio-select-hover-bg`, `--audio-select-selected-bg`, `--audio-select-active-bg`, `--audio-select-active-text`, `--audio-select-panel-bg`, `--audio-select-panel-text`, `--audio-select-radius`, `--audio-select-shadow`, `--audio-select-min-width`, `--audio-select-max-width`, `--audio-select-max-height`, `--audio-select-panel-padding`, `--audio-select-option-height`, `--audio-select-option-padding`, `--audio-select-option-radius`. Host values inherit into the top layer; available viewport space also constrains the popup.
- `test/browser/choice.py` covers keyboard, touch, selected vs active option, external rate change, sibling menus, host popover, clipped container, Shadow DOM, viewport constraints, custom height, theme inheritance and teardown. Browser accessibility snapshots can inspect combobox semantics; full screen-reader verification remains separate.

`test/browser/choice_lifecycle.py` independently exercises canceled native opening, reentrant host callbacks, position-only layout shifts, stale choice rejection, frame cancellation, and the inline fallback.

When supported, an open selector observes its trigger's intersection with the viewport and ancestor clipping regions. It closes without committing when the trigger becomes fully clipped; partial visibility does not dismiss it. The visibility observer is released on close or destruction. `test/browser/choice_visibility.py` covers both the native popover and the inline fallback.

References: [WAI-ARIA APG select-only combobox](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/examples/combobox-select-only/), [Popover API](https://developer.mozilla.org/en-US/docs/Web/API/Popover_API/Using).

## Embedded view lifecycle

Playlist focus restoration uses the owning document or ShadowRoot, including closed shadow roots. Removing a focused row moves focus to the selected surviving row, or to the playback speed control if the playlist is empty. Restoration never overrides an explicit focus change by the host. A scrub handle returned after a synchronous notification may already have lost its owner or focus; such a gesture is canceled, preserving the original play intent. `test/browser/view_lifecycle.py` exercises these cases using real browser focus, native audio, pointer and keyboard events and multiple views. The scenario uses minimal fixture geometry, not a visual regression baseline.

## Rendering stability during preview

Unchanged text, attributes, input values and style properties are not reassigned on each snapshot. A 100-step preview within one displayed second changes only the waveform and seek position styles (at most 200 mutation records, with no static control/text changes). Equivalent waveform samples preserve both SVG layers even when a metadata edit produces a new array; changed samples replace the geometry. The lifecycle scenario checks actual mutation records and node identity, not browser frame time.

## DOM test quality gate

Run `python scripts/mutate-dom.py` with Chromium and the browser test dependencies installed. The gate uses the view lifecycle, selector lifecycle, selector visibility, integration contract, option styling, scroll and scaled-container scenarios on independent temporary source mutations. All 28 curated mutants must fail an assertion, and all unmutated scenarios must pass without skips. This gate complements the full layout/browser scenarios; it does not replace them or claim exhaustive mutation or accessibility coverage.

## Destroyed views and stress fixtures

A public view handle retains only a detachable lifetime cell after `destroy()`, not the original mounting scope. The Chromium-only `test/browser/resource_lifetime.py` uses CDP garbage collection and WeakRef reachability to check 60 controller/view cycles with 45 retained destroyed handles, including open selectors and active keyboard scrub. It checks release of positioning callbacks and observers, as well as native media and detached root reachability. It also checks a 10,000-row playlist for stable row identity on metadata edits and correct ordering after a move. Its timing samples use minimal fixture styles, not a production layout or device benchmark; the renderer still creates all playlist rows. This is not a universal proof of zero leaks.

## Keyed playlist reconciliation

Structural edits preserve a longest increasing subsequence of surviving row indices and move only the remaining rows. Existing row identity and focus restoration are preserved; an empty or initially mounted list uses a batched insertion/removal. In the 10,000-row Chromium fixture, moving a single row in either direction produces two child-list mutation records (remove and insert), and appending or removing one row produces one. Forty deterministic permutations are checked against an independent quadratic longest-subsequence oracle. The full renderer still has O(n) rows and O(n log n) reconciliation in the general permutation case; it is not virtualized.

## Embedding failure boundaries

View actions report local failures only for the latest command and its selected source. Native controller errors remain authoritative; a late rejection from a replaced source cannot display a generic error over the new track. View destruction and failed mount share a cleanup path that releases the window listener, subscription, custom selector and DOM. Pending native play reactions retain only a detachable error-report cell after view destruction; the host-owned controller may continue its operation. `test/browser/integration_contract.py` covers real invalid audio followed by selection of a valid source, current setting failures and mount rollback. The Chromium resource stress scenario additionally checks detached-root reachability while a deliberately stalled native play promise and its controller remain live.

The waveform equality fixture supplies a distinct immutable array with the same sample values, not just a metadata edit that reuses a canonical array. A canceled native popover is checked in the same JavaScript task for any transient writes to expanded and active-descendant attributes, before observer or animation-frame cleanup. The integration contract also detects view-local artwork URL resolution and lost artwork-only rebasing.

## Borderless selector option states

`test/browser/choice_style.py` uses the shipped stylesheet and actual custom selector at 320px in Chromium. It checks ordinary, active, selected and hovered options for zero border widths, no outline and no box shadow. The active option has a contrasting fill, while the committed value retains a check and its own background. It checks computed/composited sRGB contrast (at least 4.5:1 for text and 3:1 for the active fill and selected check), explicit and automatic light/dark themes, standalone use, custom tokens, native popover/fallback, forced colors, keyboard focus, Escape cancellation and pointer/keyboard selection. Forced-colors panel and trigger borders remain intentional. Three CSS mutants exercise inset border restoration, removal of active fill and loss of check contrast.

## Popup scroll preservation

Native top-layer placement measures the panel against the larger available side without temporarily expanding the scrollport to the full viewport. The browser naturally preserves or clamps the manual scroll offset. An active option that was visible before resizing remains visible when space permits, while deliberate manual scrolling away from it is preserved during anchor movement. `test/browser/choice_scroll.py` checks viewport shrink, host movement, CSS maximum height changes, focus, commit/cancel and the inline fallback using the shipped stylesheet. It covers both standalone system-color contexts and explicit light/dark player themes at 320px. When ResizeObserver is available, the inline fallback also preserves active-option visibility during height changes without overriding manual scroll or introducing top-layer coordinates. The observer is disconnected on close and destruction. Six curated mutants check preservation of deliberate manual scroll, active-option reveal, fallback resize observation, observer cleanup, intermediate height writes and selection of the correct opening side. At a fixed vertical position, the 100-move Chromium fixture permits at most 100 panel style mutations and rejects intermediate height changes. Downward placement is preferred if the actual host-capped panel fits; otherwise the larger upper space is used.

## Scaled editor containers

`test/browser/choice_scale.py` verifies 22 Chromium configurations with the shipped stylesheet: explicit light and dark themes, native popover and inline fallback, ancestor CSS scale transforms (40% and 60%) and CSS zoom (60%, 150%, 200%), including a simulated absence of `currentCSSZoom`. Keyboard scroll calculations use panel-local offsets, preserving a previously visible active option through height changes without overriding intentional manual scroll. The native popup uses effective CSS zoom to convert viewport lengths and positions into its own CSS coordinates. The fallback measurement assumes the shipped border-box panel without a custom transform; arbitrary rotation or skew of the panel itself is not a supported placement contract. Four curated mutants target local scroll, local visibility, zoom conversion and measured fallback separately.
