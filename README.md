# @shelamkoff/audio

Framework-independent browser audio player (in development). The first implemented slice is the immutable playlist model. Playback, traversal and the optional DOM view are specified but not yet implemented. No npm release has been made.

See [architecture and contracts](docs/architecture.md).

```js
import { Playlist } from '@shelamkoff/audio';

const playlist = new Playlist([
  { id: 'intro', src: '/audio/intro.mp3', title: 'Introduction' },
  { id: 'chapter1', src: '/audio/chapter1.mp3', title: 'Chapter 1' },
]);
const edited = playlist.withMovedTrack('chapter1', 0);
```

A track ID identifies a playlist occurrence. The same source can occur several times with distinct IDs. Playlist edits return new values. The library does not own file uploads or blob URL lifetime.

## Development

Node.js ^20.19.0 or >=22.12.0.

```sh
npm install
npm test
npm run typecheck
npm run build:types
npm pack
```

MIT.
