# @shelamkoff/audio

Framework-independent, headless browser audio player with immutable playlists.
This is an alpha implementation; the visual component and Rector integration are not included yet.

## Usage

```js
import { Playlist, createAudioPlayer } from '@shelamkoff/audio';

const playlist = new Playlist([
  { id: 'intro', src: '/audio/intro.mp3', title: 'Introduction' },
  { id: 'chapter', src: '/audio/chapter.mp3', title: 'Chapter' }
]);

const player = createAudioPlayer({ playlist, repeat: 'all' });
const unsubscribe = player.subscribe(state => {
  console.log(state.status, state.currentTrack?.title, state.currentTime);
});

// Call from a user gesture and handle rejected playback promises.
button.addEventListener('click', () => player.play().catch(console.error));

// Later:
player.setPlaylist(playlist.withMovedTrack('chapter', 0));
// During teardown:
unsubscribe();
player.destroy();
```

The controller owns a native audio element and is independent of UI frameworks.
Import is safe without a browser document; creation requires a browser.
Selecting a track does not start playback automatically. Manual navigation
preserves playback intent. Pending requests reject with AbortError when superseded.
The current track continues without reloading when its ID and resolved source
survive a playlist update. Shuffle changes traversal, not the playlist itself.

State snapshots are immutable. Read the initial state through player.state.
Subscribe returns an idempotent unsubscribe function. Time values are seconds;
volume is in [0, 1] and playback rate in [0.5, 2]. Native format and network
support depend on the browser. The caller owns Blob URL lifetime.

## Development

Requires Node.js 20.19+ or 22.12+ as specified in package.json.

```sh
npm install
npm test
npm run typecheck
npm run build:types
npm pack
```

Offline real-media Chromium smoke test (optional Python Playwright dependency):

```sh
pip install playwright
python -m playwright install chromium
python test/browser/smoke.py
```

Set CHROMIUM_PATH to use a locally installed Chromium executable.
The smoke test creates its own silent WAV data and uses Blob URLs.
It does not establish Firefox, Safari or network-stream compatibility.

See [architecture and contract](docs/architecture.md).

MIT
