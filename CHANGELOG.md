# Changelog

## Unreleased — alpha

### Correctness and lifecycle
- Transactional scrubbing pauses playback during previews and performs at most one native seek on commit.
- Current native errors, interruptions, readiness and range changes are reconciled before publishing state.
- Superseded native play and waveform promises detach controller callbacks. Canceled waveform provider metadata no longer remains attached to unresolved provider reactions.
- Synthetic abort events cannot cancel the built-in waveform request or truncate a stream.
- Built-in waveform analysis admits two active jobs and 64 queued jobs per module instance. A canceled native Blob read or decode retains its slot until actual settlement; successful reads retain admission through decode.
- Native mixer quantization is accepted within the documented absolute tolerance; state exposes the actual value. Native range controls reconcile their real representation, including successful no-op volume and seek commands.

### Rendering and performance
- Immutable selection and source lookup reuse; unchanged state candidates are discarded without freezing.
- Keyed playlist rows use minimum-move reconciliation for permutations; unchanged static controls and buffer geometry avoid repeated DOM work.
- Borderless themed speed selector, compact/standard/playlist layouts, native keyboard input, and managed pointer scrubbing.

### Verification
- Node 20.19/22/24, strict TypeScript declarations, installed npm-package boundary, curated unit/DOM/lifetime mutations and GC stress checks.
- Browser matrix includes Chromium, Firefox, Linux WebKit and macOS WebKit. Linux WebKit native metadata failures remain a release blocker. A Chromium PCM regression checks silence during stable scrub and the resumed segment; transition-transient, physical Safari/device and screen-reader acceptance remain outstanding.
- The package is still alpha. No stable release or Rector integration is claimed.
