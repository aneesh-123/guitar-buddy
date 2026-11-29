# Vendored: Spotify Basic Pitch (browser build)

- `basic-pitch.bundle.js`: `@spotify/basic-pitch@1.0.1` + `@tensorflow/tfjs@3` + `@tonejs/midi`,
  bundled into one ES module with esbuild (`export * as tf`, plus `BasicPitch`,
  `outputToNotesPoly`, `addPitchBendsToNoteEvents`, `noteFramesToTime`).
- `model.json`, `group1-shard1of1.bin`: the Basic Pitch model weights shipped in that npm package.

Licenses: Basic Pitch and TensorFlow.js are Apache-2.0 (see LICENSE-basic-pitch), @tonejs/midi is MIT.
Kept in the repo so the test page works on GitHub Pages with no CDN or install step.

Rebuild:
    npm i @spotify/basic-pitch@1.0.1 esbuild
    echo "export * as tf from '@tensorflow/tfjs'; export { BasicPitch, addPitchBendsToNoteEvents, noteFramesToTime, outputToNotesPoly } from '@spotify/basic-pitch';" > entry.js
    npx esbuild entry.js --bundle --format=esm --minify --outfile=basic-pitch.bundle.js
