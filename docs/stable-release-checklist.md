# Stable release acceptance

A green Pages deployment is not release acceptance. Do not tag or publish a
stable version while any required check or manual acceptance item is open.
The alpha preview is independent of the stable release gate.

## Automated gate

- [ ] All Node versions, unit/coverage and targeted mutation checks pass.
- [ ] Independent deterministic PCM, traversal and controller oracle gate (`npm run test:oracle`) passes on the exact release revision.
- [ ] GC lifetime checks, strict TypeScript and installed package checks pass.
- [ ] Every required browser matrix job passes on the same release commit.
- [ ] Generated format and transport matrix passes for all advertised codecs.
- [ ] The **Full audio quality gate** job passes for the release commit.
- [ ] A `v<package version>` tag points to that exact commit and its tag CI
  passes before publishing. The aggregate job checks tag/package consistency.
- [ ] Linux WebKit native metadata issue is resolved in a supported engine, or
  support scope is explicitly revised by the maintainer; no silent skip or
  fabricated duration/seekability.

The repository maintainer should configure a branch ruleset/protection rule
for `master`: require pull requests, require the exact status check
`Full audio quality gate`, require an up-to-date branch, prohibit force pushes
and deletion, and restrict bypass. Protect release tags and use a
maintainer-approved publishing environment if a publishing workflow is added.
A workflow status alone cannot enforce repository administration settings.
No automatic npm publication is configured by this change.

## Physical playback acceptance

Record commit, browser/version, OS/device, media format/transport, result,
and evidence for each entry. Do not mark an unexecuted check as passed.

- [ ] iPhone/iPad physical Safari: first user gesture, pause/resume, lock and
  unlock, background/foreground transitions, audio interruptions, seek and
  playback rate. Record unsupported native volume behavior separately.
- [ ] macOS Safari and Android Chrome on physical devices: touch/keyboard,
  speaker and headphones, wired/Bluetooth interruptions and multiple views.
- [ ] Verify quiet drag, cancel, seek-to-end and resumed segment; listen for
  transient clicks at pause/seek/resume boundaries. PCM diagnostics complement
  but do not replace listening or physical-output verification.
- [ ] Record playback and seek for WAV, MP3, AAC, Opus and FLAC where the device
  advertises support; test slow network and a stalled download.
- [ ] Check large PCM waveform analysis on a low-end mobile device, recording
  UI responsiveness, peak memory and cancellation latency.

## Accessibility acceptance

- [ ] NVDA (Windows), VoiceOver (macOS and iOS), TalkBack (Android): correct
  accessible names and roles, track identity, slider values, keyboard/touch
  seek, custom speed selection, Escape, status and error announcement.
- [ ] Keyboard-only: Tab order and visible focus, no trap, controlled custom
  selector and disclosure, focus restoration after playlist changes.
- [ ] 200% zoom, narrow viewport, forced colors and light/dark contrast.
- [ ] Complete WCAG review; record findings and verify fixes rather than
  relying only on automated assertions.

## Status

Physical device, assistive-technology, and upstream Linux WebKit acceptance
remain open until evidence for the actual release revision is recorded.

Automatic checks superseded by newer commits may be canceled; a canceled, skipped, pending, or superseded run is not acceptance. Use the complete passing gate for the actual release revision. Failure-triggered native diagnostics run after required integration checks so a slow upstream probe cannot consume the time needed by the primary assertions.

