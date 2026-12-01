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
  layout: 'playlist', showArtwork: true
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

A player owns a native audio element; importing the package is SSR-safe, but player creation requires a browser. Use `play()` within a user gesture and handle its rejected promise. Manual navigation preserves playback intent. Pending requests reject with `AbortError` when superseded. Current playback is retained if the selected ID and resolved source survive a playlist update. Shuffle changes traversal, not the playlist itself.

Snapshots are immutable. Read the initial state through `player.state`; `subscribe` returns an idempotent unsubscribe function. Time is in seconds, volume in [0,1], playback rate in [0.5,2]. Native format and network support depend on the browser. The caller owns Blob URL lifetime.

## View

`mountAudioPlayer(holder, player, options)` supports `layout: 'playlist' | 'compact'` (playlist by default), `showArtwork` (false by default), and partial `labels` to localize control text. Multiple views may subscribe to one player; destroying a view does not destroy its controller. All controls are native buttons, range inputs and a speed select. Track content is rendered as text.

Import the stylesheet only if using the DOM view. Override CSS variables on `.audio-player` after the default stylesheet, e.g. `--audio-bg`, `--audio-surface`, `--audio-text`, `--audio-muted`, `--audio-border`, `--audio-accent`, `--audio-on-accent`, `--audio-radius`, `--audio-gap`. The default theme follows the system light/dark preference.

## Online demo

[Open the GitHub Pages demo](https://shelamkoff.github.io/audio/) (after Pages is enabled and deployed).

The site contains both player layouts, generated test tones, and local-file playlists. The Pages workflow runs on pushes to `master` and can also be started manually. It tests the library and publishes only the static demo and browser source assets, with no npm install or build dependencies.

For the initial setup, open the repository's **Settings → Pages** and select **GitHub Actions** as the publishing source. Then run the **Deploy audio demo to GitHub Pages** workflow from the Actions tab. The build is also available locally with `npm run build:pages`; serve the generated `_site/` directory with a static HTTP server.

## Development

Node.js ^20.19.0 or >=22.12.0.

```sh
npm install
npm test
npm run typecheck
npm run build:types
npm pack
```

Offline real-media Chromium integration checks (optional Python Playwright dependency):

```sh
pip install playwright
python -m playwright install chromium
python test/browser/smoke.py
python test/browser/view.py
```

Set `CHROMIUM_PATH` to use a locally installed Chromium executable. Tests generate their own silent WAV data and use Blob URLs. They do not establish Firefox, Safari or network-stream compatibility.

Serve the repository with any static HTTP server and open `/demo/` to explore both layouts, generated test tones, and local-file playlists. For example, run `python -m http.server 8000` and visit `http://localhost:8000/demo/`.

See [architecture and contract](docs/architecture.md).

MIT
