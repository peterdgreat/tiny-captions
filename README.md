# tiny-captions

An accessible captioned audio player and transcript toolkit for the web. Zero dependencies. Add optional on-device speech recognition with [TinyASR](https://github.com/dkaraush/tinyasr) and your recordings never leave the browser.

**Live demo:** [peterajayi.pages.dev/captions](https://peterajayi.pages.dev/captions/)

## What it does

- Native `<audio>` player paired with a clickable, word level transcript
- Timestamp buttons and word click seeking, with keyboard and screen reader support
- Word highlight during playback and optional follow along scrolling
- Copy transcript, download SRT, download WebVTT
- Core helpers for cue grouping, timestamp formatting and Markdown notes
- React wrapper with no JSX build step
- Optional TinyASR adapter: downloads a small quantized model once, caches it, and transcribes locally in a Web Worker

## Quick start

### Web component

```html
<script type="module" src="/path/to/src/captioned-audio.js"></script>

<captioned-audio
  src="/weekly-sync.m4a"
  label="Weekly sync"
  filename="weekly-sync"></captioned-audio>

<script type="module">
  const player = document.querySelector('captioned-audio');

  // TinyASR words: [{ text, start, end, join }]
  player.setWords(words);

  // Or explicit cues: [{ start, end, text }]
  // player.setCues(cues);
</script>
```

### React

```jsx
import { CaptionedAudioPlayer } from 'tiny-captions/react';

export function Recording({ src, words }) {
  return (
    <CaptionedAudioPlayer
      src={src}
      words={words}
      label="Client interview"
      filename="client-interview"
      onWordChange={(detail) => console.log(detail.index, detail.word)}
    />
  );
}
```

The React wrapper is plain `createElement`, so it works with React 18 and 19 and any bundler.

### Transcribe on device

```js
import { TinyASR } from 'tiny-captions/tinyasr';

const engine = new TinyASR({
  wasmUrl: '/assets/tinyasr.wasm',
  workerUrl: '/assets/tinyasr-worker.js',
});

const controller = new AbortController();

const result = await engine.transcribe(file, {
  language: 'en',
  signal: controller.signal,
  onProgress: ({ phase, progress, words, text }) => {
    // phase: 'engine' | 'download' | 'decode' | 'transcribe'
    console.log(phase, progress);
    if (words) player.setWords(words); // live captions while transcribing
  },
});

player.setWords(result.words);
```

`workerUrl` defaults to the `tinyasr-worker.js` file next to `tinyasr.js`, so copying the `src/` folder keeps it working. If you move the worker, pass `workerUrl` explicitly.

## Install and run the demo locally

Clone or copy this folder, then serve it over localhost (secure context is required for workers and audio decoding):

```sh
python3 -m http.server 8000
# open http://localhost:8000
```

The demo uses the single threaded `wasm/tinyasr.wasm` build, so no special COOP or COEP headers are needed. The speech model downloads from Hugging Face on first use (about 33 MB for English) and is cached with the Cache Storage API.

Run the unit tests with Node 20 or newer:

```sh
node --test tests/
```

## Core API

```js
import {
  normalizeWords,
  joinWords,
  groupIntoCues,
  normalizeCues,
  formatTimestamp,
  formatClock,
  toSRT,
  toVTT,
  findActiveWord,
  toMarkdown,
  slugify,
} from 'tiny-captions';
```

| Function | Purpose |
| --- | --- |
| `normalizeWords(input)` | Accepts word objects, a `{ words }` object or JSON; fills missing timings |
| `groupIntoCues(words, options)` | Groups words into cues. Options: `maxChars` (46), `maxDuration` (6), `maxWords` (14) |
| `toSRT(input, options)` | SubRip text from cues or words |
| `toVTT(input, options)` | WebVTT text from cues or words |
| `findActiveWord(words, time)` | Index of the word playing at `time`, or `-1` |
| `toMarkdown(session)` | Notes and timestamped transcript as Markdown |
| `joinWords(words)` | Build text, respecting TinyASR's `join` flag for scripts without spaces |

Word objects look like `{ text, start, end, join? }` with times in seconds. Break tokens with `text: "\n"` or `"\n\n"` are supported.

## `<captioned-audio>` element

### Attributes

| Attribute | Description |
| --- | --- |
| `src` | Audio URL. Omit to show a transcript only |
| `label` | Accessible name for the audio element and transcript region |
| `filename` | File name stem used for SRT and VTT downloads |
| `follow` | Set to `false` to turn off automatic cue scrolling |
| `hide-export` | Hide the copy and download buttons |

### Properties and methods

| Member | Description |
| --- | --- |
| `words` / `setWords(words)` | Set word timestamps, rebuilds cues |
| `cues` / `setCues(cues)` | Set explicit cues, overrides word grouping |
| `duration` | Longest known time from audio, cues or words |
| `seek(seconds, { play = true })` | Jump to a time and optionally play |
| `getSRT()`, `getVTT()` | Export caption text |
| `getTranscriptText()` | Plain transcript |

### Events

- `captionsready`: `detail: { cues, words }`, fired after words or cues are set
- `wordchange`: `detail: { index, word, time }`, fired on main thread during playback

## TinyASR adapter

```js
new TinyASR(options)
```

| Option | Default | Notes |
| --- | --- | --- |
| `wasmUrl` | `./tinyasr.wasm` | Single threaded `tinyasr.wasm` build |
| `workerUrl` | `./tinyasr-worker.js` next to `tinyasr.js` | Module worker |
| `modelsBase` | Hugging Face TinyASR `models/` folder | Base URL for `.tzf.gz` models |
| `assetsBase` | same as `modelsBase` | Base URL for `silero_vad.onnx.gz` and `tinypar.tpar.gz` |
| `cacheName` | `tinyasr-models-v1` | Cache Storage name; pass `false` to disable |
| `beam` | `1` | Greedy decoding, matching the TinyASR demo |

`engine.transcribe(input, { language, beam, decode, onProgress, signal })` accepts a `Blob`, `File`, `ArrayBuffer` or 16 kHz mono `Float32Array` (with `decode: false`). It resolves to:

```js
{ words, text, duration, language, rtf, elapsed }
```

`rtf` is the real time factor, so `1 / rtf` is how many times faster than real time the device transcribed.

Supported language codes are exported as `LANGUAGES` (English, Spanish, French, German, Portuguese, Italian, Russian, Ukrainian, Dutch and more). Each model file covers one or more related languages.

### Self hosting the engine files

Copy these from the TinyASR repository if you do not want to load them from Hugging Face:

- `wasm/tinyasr.wasm` (already in this repository)
- `models/silero_vad.onnx.gz`
- `models/tinypar.tpar.gz`
- the `.tzf.gz` model files you need (30 to 38 MB each)

Then set `modelsBase` and `assetsBase` to your own URLs. The server must send CORS headers if the files are on another origin.

## Accessibility notes

- Audio uses native controls and always has an accessible name (falls back to duration when no label is set).
- Each cue has a real button with an accessible name such as “Play from 0:12”. Words are pointer shortcuts, not extra tab stops.
- The transcript region is labelled per player and scrollable with the keyboard.
- Active words use background, bold and underline so colour is not the only signal.
- Status updates use a polite live region and never move focus.
- Reduced motion and forced colours are respected.

Automated checks are not a conformance claim. Test with a keyboard and a screen reader on the pages where you use it.

## Limitations

- TinyASR does not currently list Yoruba, Hausa, Igbo or Nigerian Pidgin. English recognition handles Nigerian English accents, and a custom fine tuned model can be added later.
- There is no language auto detection in this adapter. Pass the language code explicitly.
- Audio is decoded in memory, so very long files need enough RAM. Split multi hour recordings or use a streaming pipeline for those.
- Higher beam values were observed to drop the first phrase on short clips with the current TinyASR WebAssembly build, so the default is greedy decoding (`beam: 1`).

## Credits and licence

Library code is MIT licensed. See [LICENSE](./LICENSE).

Speech recognition is provided by [TinyASR](https://github.com/dkaraush/tinyasr), Apache 2.0. Model files are downloaded from the [TinyASR Hugging Face repository](https://huggingface.co/TelegramMessenger/TinyASR). The `wasm/tinyasr.wasm` file in this repository is the unmodified TinyASR web build.

Built by [Peter Ajayi](https://peterajayi.pages.dev/).
