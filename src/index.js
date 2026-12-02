/** @typedef {import('./playlist.js').TrackInput} TrackInput */
/** @typedef {import('./playlist.js').Track} Track */
export { Playlist, createTrack } from './playlist.js';
/** @typedef {import('./player.js').AudioPlayer} AudioPlayer */
/** @typedef {import('./player.js').AudioPlayerOptions} AudioPlayerOptions */
/** @typedef {import('./player.js').PlayerState} PlayerState */
/** @typedef {import('./player.js').ScrubSession} ScrubSession */
/** @typedef {import('./player.js').PlaybackFailure} PlaybackFailure */
/** @typedef {import('./player.js').PlaybackStatus} PlaybackStatus */
/** @typedef {import('./player.js').RepeatMode} RepeatMode */
export { createAudioPlayer } from './player.js';
export { createWaveformPeaks } from './waveform.js';
/** @typedef {import('./waveform-loader.js').WaveformLoadOptions} WaveformLoadOptions */
/** @typedef {import('./waveform-loader.js').WaveformBindingOptions} WaveformBindingOptions */
export { loadAudioWaveform, bindAudioWaveforms } from './waveform-loader.js';
