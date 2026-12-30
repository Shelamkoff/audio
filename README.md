# @shelamkoff/audio

Framework-independent browser audio player with immutable playlists and an optional DOM view. Alpha implementation; Rector integration is not included.

## Usage

```js
import { Playlist, createAudioPlayer } from '@shelamkoff/audio';
import { mountAudioPlayer } from '@shelamkoff/audio/view';
import '@shelamkoff/audio/styles.css';

const playlist = new Playlist([
  { id: 'intro', src: '/audio/intro.mp3', title: 'Introduction' },
  { id: 'chapter', src: '/audio/chapter.mp3', title: 'Chapter' }
]);
const player = createAudioPlayer({ playlist, repeat: 'all' });
const view = mountAudioPlayer(document.querySelector('#player'), player, {
  layout: 'playlist', timeline: 'waveform', theme: 'auto', showArtwork: true
});
// Headless use does not require the view or stylesheet.
const unsubscribe = player.subscribe(state => {
  console.log(state.status, state.currentTrack?.title, state.currentTime);
});
// When replacing data:
player.setPlaylist(playlist.withMovedTrack('chapter', 0));
// During teardown:
unsubscribe();
view.destroy();
player.destroy();
```

A player owns a native audio element; importing the package is SSR-safe, but player creation requires a browser. Use `play()` within a user gesture and handle its rejected promise. `next()` and `previous()` preserve playback intent when moving to another track. In contrast, `select(id)` switches to a different track without starting playback (selecting the current ID is a no-op). Use `play(id)` to select a track and start playback within the same user gesture. Pending requests reject with `AbortError` when superseded. If the current native play promise fulfills after the recording has already reached its native paused/ended state, the request succeeds and natural completion is processed once rather than reported as an unsolicited pause. If the engine delays its play promise after a seek, the player can also confirm playback from two consecutive time updates showing progress in the same growing native played range. Current playback is retained if the selected ID and resolved source survive a playlist update. Shuffle changes traversal, not the playlist itself.

The default `preload: 'metadata'` is a hint. For short clips where you need to seek before the first play, `preload: 'auto'` lets the browser read the full timeline, including the final granule in Ogg files. This can download more data. Only seek within the ranges the browser actually reports.

Snapshots are immutable. Read the initial state through `player.state`; `subscribe` returns an idempotent unsubscribe function. Subscribers and the optional `onListenerError` callback are called without an object receiver; bind methods that require their owner. Time is in seconds, volume in [0,1], playback rate in [0.5,2]. Volume changes accept native mixer quantization of at most 0.00005 (0.005 percentage points) for interior values; 0 and 1 must be exact. Snapshots expose the actual native volume, not the requested value. Larger deviations or native setter failures reject with NotSupportedError. Native format and network support depend on the browser. The caller owns Blob URL lifetime.

## View

`mountAudioPlayer(holder, player, options)` creates an optional DOM view.

| Option | Values | Default |
|---|---|---|
| `layout` | `compact`, `standard`, `playlist` | `playlist` |
| `timeline` | `waveform`, `progress` | `waveform` |
| `waveformScale` | `relative`, `absolute` | `relative` |
| `theme` | `auto`, `light`, `dark` | `auto` |
| `showArtwork` | boolean | false |
| `labels` | partial `PlayerLabels` (including playback errors) | English |

Labels may be provided through own properties or inherited properties (including class getters). Only documented label names are read once when mounting; unspecified labels and labels explicitly set to `undefined` retain their defaults.

Compact mode exposes playback, timeline and speed directly; its More controls button expands track navigation, shuffle, repeat and volume. Standard mode shows those controls without the playlist; playlist mode also shows track rows. Multiple views may subscribe to one player; destroying a view does not destroy its controller. Playback, seek and volume retain native button/range semantics. Playback speed uses a custom controlled select-only combobox with keyboard and touch support. Track content is rendered as text. `state.currentArtwork` is the validated absolute artwork URL (or null) from the controller's resolution base. All views, including views mounted in another document, use it when `showArtwork` is enabled. Revalidating an artwork-only change publishes a new snapshot without restarting audio.

### Real waveform data

Pass an optional `waveform` array of 1–512 finite absolute PCM peaks in [0,1] on each track. The array represents consecutive, equal-duration intervals of the whole recording, and is copied and frozen. The display aggregates at most 80 bars by maximum peak, with a small visual minimum height for silence. By default, `waveformScale: 'relative'` scales each track to its own maximum peak, so quiet recordings use the available waveform height. Set `waveformScale: 'absolute'` to preserve the same full-scale amplitude reference across tracks. Silent tracks retain minimum-height bars in both modes. Scaling is visual only: the original peaks, media volume and seeking are unchanged.

```js
import { createWaveformPeaks, Playlist } from '@shelamkoff/audio';

// decodedBuffer is an AudioBuffer already obtained by the host.
const channels = Array.from({ length: decodedBuffer.numberOfChannels },
  (_, channel) => decodedBuffer.getChannelData(channel));
const waveform = createWaveformPeaks(channels, 96);
const playlist = new Playlist([{ id: 'voice', src: '/voice.wav', waveform }]);
```

The helper scans equally sized, nonempty Float32Array channels and clips amplitudes above 1. It produces at most the requested number of bins (default 96) and does not retain PCM. It does not fetch or decode audio, so the host can use precomputed peaks or decode its own files. The view falls back to a native seek bar when peaks are absent or a finite, fully seekable duration is not available. No fake waveform is drawn. Both timelines use the same accessible native range input. The painted progress rail and pointer mapping share one measured geometry, including custom thumb dimensions. Arrow keys preview by five seconds, Home/End reach the available range boundaries, and Page Up/Down move by ten percent. Held seek keys commit once on release; focus loss and Escape cancel.

### Transactional seeking

Both timelines pause the underlying media at pointer-down, update a shared preview during dragging, perform one seek on pointer-up, and resume only if the previous play intent is still current. Escape, focus loss, pointer cancellation and view disposal discard the preview. An explicit transport command supersedes stale gestures. The actual media position remains available as `state.currentTime`; the preview is `state.scrubTime` (null when inactive).

Headless consumers may use the same contract:

```js
const session = player.beginScrub();
session.preview(12);
session.preview(20);
await session.commit(); // or await session.cancel()
```

Stale sessions are inactive and have no further effect. Seeking to the exact end does not restart the recording. See the [interaction and UX checklist](https://github.com/Shelamkoff/audio/blob/master/docs/ui-checklist.md).

### Automatic waveform analysis (opt-in)

```js
import { bindAudioWaveforms, loadAudioWaveform } from '@shelamkoff/audio';

const unbind = bindAudioWaveforms(player, {
  load: (track, signal, source) => loadAudioWaveform(source, { signal, bins: 96 }),
  onError: (error, track) => console.warn('Waveform unavailable', track.id, error)
});
// One binding per player, shared by every mounted view; a second active binding throws InvalidStateError. Dispose the old binding before replacing it.
unbind(); // Also disposed automatically when player.destroy() is called.
```

`loadAudioWaveform(source, options)` accepts a Blob (including a File) or HTTP(S)/Blob URL. It downloads the entire file if given a URL, requires CORS permission for cross-origin URLs, uses same-origin credentials, and decodes via an OfflineAudioContext at 16 kHz. Fragmented response collection yields to the task queue after every 512 chunks (including empty chunks), allowing timer and UI cancellation to be delivered before decoding. Defaults: 16 MiB encoded data, 600 seconds duration, 20 million decoded samples across channels, 96 bins, a 60-second cooperative deadline (including admission queue, fetch, Blob read and native decode). Override `maxBytes`, `maxDuration`, `maxSamples`, `bins` and `timeoutMs` as appropriate. The deadline rejects with `TimeoutError`; set `timeoutMs: null` to explicitly disable it. Browser task throttling can delay timer delivery. Timed-out native reads/decodes still hold their slots until native settlement; queued callers can time out even when no slot becomes available. The duration/sample limits in the default `mode: 'native'` are checked **after** native decoding, not a hard memory cap for untrusted compressed files. For untrusted uncompressed little-endian RIFF/WAVE files, opt into `mode: 'pcm-wav'`: it validates the RIFF size, chunk layout, channels, sample rate, sample width, duration and aggregate sample count before directly scanning encoded samples. Supported formats are integer PCM (8/16/24/32 bits) and 32-bit IEEE float, with ordinary 16-byte or empty-extension 18-byte format chunks; compressed, RF64, extensible, malformed and excessively fragmented files are rejected. The scan does not allocate a decoded PCM buffer or invoke Web Audio; peaks reflect the original sample rate, not native resampling to 16 kHz. It yields to the task queue after every 262,144 samples. Prefer trusted server-generated peaks for large or untrusted compressed media; native decoding cannot provide the same hard predecode bound. Aborting cancels fetch and rejects the result, but cannot interrupt a native decode already in progress. Built-in analysis shares a FIFO scheduler per module instance: at most two active jobs (including encoded reads, native decoding and peak scanning) and 64 waiting jobs. Large decoded PCM buffers are scanned in batches of at most 262,144 samples before yielding to the task queue. The original bin boundaries and maximum-amplitude calculation are unchanged; no second full decoded buffer is allocated. The synchronous public `createWaveformPeaks` helper retains its existing behavior. Waiting jobs do not fetch or decode, and cancellation removes them from the queue. Where native `AbortSignal.any` is available, cancellation uses private dependent signals so earlier application abort listeners cannot suppress delivery. Older engines observe the caller signal directly; prompt event-driven cancellation still requires delivery to the library's listener. If a host blocks that delivery, the original signal's aborted state is nevertheless checked at final settlement, and an earlier caller abort is preserved when the cooperative deadline fires. Additional requests reject with `QuotaExceededError`. An aborted native Blob read or decode retains its slot until native settlement; if the browser never settles it, that slot cannot be reclaimed safely. A successful Blob read hands the same slot to decoding. Native fetch/stream cancellation releases logical admission after cleanup; a host-provided fetch that ignores cancellation may independently keep network work alive. This bounds concurrent library-initiated work, not the decoder's native memory or work independently started by callers.

The optional binding starts work only for the selected track without peaks. It aborts stale jobs, ignores late results, preserves newer track metadata and playback position, and does not retry failures while the same source remains selected. A provider can return null to skip analysis. Existing peaks always take precedence. Errors never stop playback, and the seek bar remains usable. The provider's `load` and optional `onError` callbacks are invoked as plain functions; bind instance methods that need their own receiver. A custom provider may use its own authorized fetch or precomputed peaks. `state.currentSource` is the requested absolute media URL selected by the controller (or null); it is not the final URL after redirects. A provider receives that URL as its third argument, while the track retains its original `src`. Use the third argument for URL analysis. Existing two-argument providers remain valid. Publication does not re-resolve media URLs or restart playback. Explicit playlist replacement revalidates the resolution base, cancels analysis of a superseded resource, and discards automatically generated peaks reused for a different URL. Fresh host-provided waveform arrays remain authoritative. If the bytes behind an unchanged URL change, the host must invalidate any cached waveform.

The demo analyzes local files only via `mode: 'pcm-wav'`, avoiding a second native decoder for arbitrary user-selected compressed media. Unsupported or oversized analysis inputs retain the ordinary seek bar when native playback is available. This is a bound on waveform analysis, not a guarantee about the browser's playback decoder. The core does not automatically download complete audio files.

### Theming

The default theme follows the system preference. Set a theme at mount or call `view.setTheme('dark')` to change it independently of other views. Import the stylesheet only if using the DOM view.

Public CSS custom properties inherit from the host container or can be set directly on `.audio-player`. No global theme class, rebuild, or changes to the controller are required. The selected light/dark palette supplies defaults for unspecified tokens.

```css
.article-audio {
  --audio-accent: #006a60;
  --audio-on-accent: #fff;
  --audio-radius: 8px;
  --audio-padding: 12px;
  --audio-control-size: 44px;
  --audio-wave-height: 40px;
  --audio-wave-played: var(--audio-accent);
}
```

| Role | Public CSS tokens |
|---|---|
| Surfaces and text | `--audio-bg`, `--audio-surface`, `--audio-text`, `--audio-muted`, `--audio-border`, `--audio-color-scheme` |
| Actions | `--audio-accent`, `--audio-on-accent`, `--audio-focus`, `--audio-disabled-opacity` |
| Waveform and buffer | `--audio-wave-unplayed`, `--audio-wave-played`, `--audio-playhead`, `--audio-playhead-width`, `--audio-wave-height`, `--audio-buffer-color`, `--audio-buffer-track` |
| Shape and layout | `--audio-radius`, `--audio-border-width`, `--audio-gap`, `--audio-padding`, `--audio-control-size`, `--audio-control-radius`, `--audio-play-radius`, `--audio-icon-size`, `--audio-artwork-size`, `--audio-artwork-radius`, `--audio-list-max-height` |
| Progress and volume | `--audio-progress-track`, `--audio-progress-fill`, `--audio-progress-thumb`, `--audio-progress-height`, `--audio-progress-thumb-size`, `--audio-volume-height`, `--audio-volume-thumb-size` |
| Playlist | `--audio-track-selected-bg`, `--audio-track-height`, `--audio-track-radius` |
| Density | `--audio-row-gap`, `--audio-secondary-control-size`, `--audio-touch-control-size` |
| Custom selector | `--audio-select-bg`, `--audio-select-hover-bg`, `--audio-select-selected-bg`, `--audio-select-active-bg`, `--audio-select-active-text`, `--audio-select-panel-bg`, `--audio-select-panel-text`, `--audio-select-radius`, `--audio-select-shadow`, `--audio-select-min-width`, `--audio-select-max-width`, `--audio-select-max-height`, `--audio-select-panel-padding`, `--audio-select-option-height`, `--audio-select-option-padding`, `--audio-select-option-radius` |
| Typography | `--audio-font-family`, `--audio-font-size`, `--audio-line-height`, `--audio-title-size`, `--audio-secondary-size`, `--audio-time-size` |

Containers and rows have no borders by default. Set `--audio-border-width` and `--audio-border` to opt into an outer border. Pointer focus is unboxed; keyboard focus has a visible underline. Playback speed uses a themed popup rather than the operating-system option list. On engines supporting the Popover API it renders in the top layer without being clipped by parent overflow; older engines use an inline fallback.

Keep foreground/background pairs readable when supplying a custom palette; set both accent and on-accent colors. Keep controls large enough for keyboard and touch users. Tokens beginning with `--_audio-` are internal implementation details, not public customization points.

## Online demo

[Open the GitHub Pages demo](https://shelamkoff.github.io/audio/) (after Pages is enabled and deployed).

The site contains three player layouts, real waveforms for generated test audio, a light/dark/system selector, a custom accent example, and local-file playlists. The Pages workflow runs on pushes to `master` and can also be started manually. It tests the library and publishes only the static demo and browser source assets, with no npm install or build dependencies.

For the initial setup, open the repository's **Settings → Pages** and select **GitHub Actions** as the publishing source. Then run the **Deploy audio demo to GitHub Pages** workflow from the Actions tab. The build is also available locally with `npm run build:pages`; serve the generated `_site/` directory with a static HTTP server.

## Development

Node.js ^20.19.0 or >=22.12.0. The development compiler is pinned to TypeScript 5.9.3 with a committed npm lockfile; CI uses `npm ci` to install the integrity-checked dependency without running install scripts.

```sh
npm ci
npm test
npm run typecheck
npm run build:types
npm pack
npm run test:package
```

The package test creates an actual npm archive, installs it in an isolated offline consumer, checks the public runtime/SSR exports and stylesheet, and typechecks the installed declarations with NodeNext and Bundler resolution and `noUncheckedSideEffectImports`. The stylesheet export has a side-effect-only declaration; it does not promise a JavaScript value export.

### Core coverage and mutation checks

Run the following quality gates using Node.js 22.x (the version family used for the coverage and mutation CI job):

```sh
npm run test:coverage
npm run test:oracle
npm run test:mutation
node --expose-gc scripts/check-core-lifetime.mjs
node --expose-gc scripts/check-decode-lifetime.mjs
node --expose-gc scripts/check-provider-lifetime.mjs
node scripts/mutate-lifetime.mjs
```

Coverage thresholds for the aggregate headless modules are 95% lines, 90% branches and 90% functions. The report lists each module separately; DOM view and selector code are covered by browser scenarios, not by this headless measurement.

The dependency-free mutation runner verifies the original unit suite, then runs the full core unit suite against independent, curated contract mutations (the runner reports the current count) in temporary directories. It never modifies the working source tree. An assertion failure is required to count a mutant as detected; surviving, invalid or inconclusive mutations fail the gate. This is a targeted regression check, not an exhaustive library-wide mutation score. The separate explicit-GC checks exercise 320 controller/media pairs, 100 canceled decoder operations and 100 canceled Blob reads in pairs, and 100 canceled provider metadata records while retaining stale handles or unresolved native/provider promises. The lifetime mutation gate deliberately restores retention defects. These are Node-specific reachability stress checks, not universal memory bounds.

Browser integration checks (optional Python Playwright dependency; use the CI-pinned version):

```sh
pip install playwright==1.65.3
python -m playwright install chromium
python test/browser/smoke.py
python test/browser/view.py
python test/browser/view_lifecycle.py
python test/browser/integration_contract.py
python test/browser/scrub.py
python test/browser/choice.py
python test/browser/choice_style.py
python test/browser/choice_scroll.py
python test/browser/choice_scale.py
python test/browser/choice_lifecycle.py
python test/browser/choice_visibility.py
python test/browser/waveform.py
python test/browser/loader.py
# Requires FFmpeg with MP3, AAC, Opus and FLAC encoders:
python test/browser/formats.py
```

Set `CHROMIUM_PATH` to use a locally installed Chromium executable. The browser scenarios generate WAV fixtures and use Blob URLs, local HTTP fixtures or simulated Fetch responses. Set `AUDIO_BROWSER=firefox` or `AUDIO_BROWSER=webkit` and install the matching Playwright browser to exercise the other engines. The CI workflow also runs `npm run build:pages` followed by `python test/browser/pages_network.py` against local HTTP servers with range and CORS responses. CI exercises headless WebKit on Ubuntu 24.04 and Ubuntu 26.04 (different GStreamer media stacks), plus macOS 15 (Apple media backend), without masking failures on any platform. A separate headed WebKit job on Ubuntu 26.04 uses Xvfb to exercise the GTK port alongside the headless WPE port; it runs the same integration assertions and independent native probes without overriding either headless result. To run the headed Linux checks locally, use `AUDIO_BROWSER=webkit AUDIO_BROWSER_MODE=headed xvfb-run -a python test/browser/view.py` with the matching browser and Xvfb installed. WebKit automation is not a substitute for testing Safari on physical Apple devices. Linux WebKit/GStreamer has exhibited native zero-duration/no-seekable-range failures even with an independent HTMLAudioElement. If the Ubuntu 26.04 headless view test fails, CI also repeats the independent HTTP reload probe with WebKit's `WEBKIT_GST_USE_PLAYBIN2=1` diagnostic switch and browser/GStreamer logging. The switch is applied only to the probe; it does not change library behavior or the required default browser tests. Blob resources continue to require playbin3 in the upstream implementation. The upstream [playbin3 regression report](https://bugs.webkit.org/show_bug.cgi?id=328474) is a related lead, not proof of the same root cause. In the [December 4, 2026 verification run](https://github.com/Shelamkoff/audio/actions/runs/47329325796), Linux WebKit 27.2 (Playwright 1.65.3, revision 2388) failed the same initial-duration and waveform integration assertions in WPE (GStreamer 1.24.2 and 1.28.2) and GTK (GStreamer 1.28.2). The [Ubuntu 26.04 native probe](https://github.com/Shelamkoff/audio/actions/runs/47329325796/job/145028587861) confirmed legacy playbin selection in the browser logs, but all four HTTP reload/seek modes still timed out. Native duration queries failed, followed by a zero-duration report or a duration shortened to the actual position. Neither switching ports, upgrading GStreamer between these versions, nor selecting legacy playbin resolved the tested defect. These observations apply to the tested builds and fixtures; they do not establish that all Linux WebKit versions or audio formats are affected. That CI job remains required; no browser-specific fabricated duration or skipped integration assertion is used. The Chromium-only PCM signal scenario measures actual decoded media input during a stable scrub preview and after resume. It additionally records adjacent-sample jumps, peak amplitudes and nonzero sample counts in the first callbacks around pause/seek/resume, with finite bounded fixture amplitudes asserted. These diagnostics are callback-timed; they do not certify physical speaker output or perceptual click-free playback. Manual screen-reader/device acceptance remains separate.

The Chromium job also runs `python test/browser/audio_signal.py` and `python scripts/mutate-dom.py` with Playwright installed. It exercises curated independent mutations of playlist focus, scrub ownership, waveform rendering, artwork identity, custom selector lifecycle, scroll preservation and option styling contracts in temporary source copies. A passing baseline without skipped checks and an actual assertion failure for each mutant are required; timeouts and runner failures do not count as detected mutations. It is not a full DOM mutation score or visual certification. The Chromium-only `python test/browser/resource_lifetime.py` checks repeated mount/destroy reachability (CDP GC) and a 10,000-row playlist. This uses minimal fixture styles and complements, rather than replaces, the visual scenarios.

Serve the repository with any static HTTP server and open `/demo/` to explore all three layouts, generated audio, theme controls, and local-file playlists. For example, run `python -m http.server 8000` and visit `http://localhost:8000/demo/`.

See [architecture and contract](https://github.com/Shelamkoff/audio/blob/master/docs/architecture.md). See also the [changelog](https://github.com/Shelamkoff/audio/blob/master/CHANGELOG.md).

MIT

The shared custom selector uses borderless options with a filled active descendant and a separate selected-value check. Customize `--audio-select-active-bg` and `--audio-select-active-text` as a contrast-preserving pair (defaults to the player accent/on-accent); `--audio-select-selected-bg` controls the committed option background. The keyboard focus indicator on the trigger is retained. Forced-colors mode uses the system highlight and text colors for options and retains accessibility borders on the panel and trigger.

CI actions are pinned to immutable commit hashes matching the verified workflow revisions. Dependabot proposes npm and GitHub Actions updates for review; updates are not automatically merged. GitHub Pages is an alpha preview, built after the core tests; it is not a stable-release acceptance gate. Stable release requires passing the complete browser matrix and the outstanding physical-device and accessibility acceptance.

The generated format matrix uses FFmpeg to create original stereo WAV, MP3, AAC/M4A, Ogg/Opus and FLAC fixtures without external recordings. Every codec advertised by each native browser is tested over Blob and HTTP, including real metadata, playback, transactional seek and resumed playback. An empty native `canPlayType` response for an optional codec is reported as unsupported; advertised support followed by failure is not skipped. PCM WAV is mandatory, and its strict waveform path is tested in both transports.

Release readiness is reported by the `Full audio quality gate` aggregate job, which requires both complete CI matrices and also checks version tags against package.json. See [stable release acceptance](docs/stable-release-checklist.md) for branch protection configuration and mandatory physical-device/accessibility verification. No publication is triggered automatically.

After a Linux WebKit view failure, `test/browser/diagnose_native_document.py` compares native metadata/seek for identical WAV bytes across document initialization and HTTP/1.0 vs HTTP/1.1, recording the served range requests. It is an independent diagnostic, not a bypass of required tests.

The CI workflow runs required browser integration checks before the optional failure-triggered native diagnostic probes. Probes have individual time limits and cannot waive an earlier failure. Superseded automatic branch/PR runs on the same ref are canceled to preserve runner capacity; explicitly dispatched diagnostic runs and distinct release tags are not canceled by a new branch push. Only a complete successful run for the exact release revision counts as acceptance.

Cancellation is reconciled at the public waveform promise's final settlement boundary, including the microtask interval after scanning completes. An aborted request returns its authoritative cancellation reason rather than stale peaks or a superseded native failure.

The waveform loader reads only its documented option fields, including inherited and nonenumerable properties, once per request. Unrelated getters are not evaluated. This ensures supplied analysis modes and resource limits are not accidentally replaced by defaults when options come from a class instance or property descriptor.

The dependency-free `npm run test:oracle` gate uses a fixed random seed, independent frame-major PCM peak computation, generated integer/float WAV fixtures, deliberately invalid headers and truncations, cooperative decoded-buffer boundaries, and a linear traversal oracle over randomized playlist edits. The script runs separately from mutation testing so the expensive numerical comparisons are not repeated for each mutant. Native decoding is controlled by a test double; the browser matrix remains required for actual media behavior.

The controller oracle also exercises a stale native settlement matrix and 100 fixed-seed sequences of 200 transport, metadata, native event and scrub operations. It checks immutable snapshots, source identity, actual native settings and ranges, independent seek clamping, request settlement before native completion, detached media listeners and inert handles after destruction. Controlled media doubles test ordering rather than real browser behavior.

The waveform binding captures its documented `load` and optional `onError` callbacks exactly once and validates those captured values before claiming controller ownership. It accepts structural option objects, including inherited getters, but not arrays or functions masquerading as an options record.
