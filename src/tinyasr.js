/**
 * TinyASR adapter for tiny-captions.
 * Runs the TinyASR speech recognition model fully in the browser through WebAssembly.
 *
 * TinyASR is Apache-2.0 licensed: https://github.com/dkaraush/tinyasr
 * Models are hosted on Hugging Face and downloaded on first use, then cached.
 */
import { joinWords } from './core.js';

export const DEFAULT_MODELS_BASE = 'https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/';

/** Language codes supported by the TinyASR models. Size is the gzip download per model file. */
export const LANGUAGES = {
  en: { label: 'English', file: 'en-ru-uk.tzf', sizeMb: 33.4 },
  ru: { label: 'Russian', file: 'en-ru-uk.tzf', sizeMb: 33.4 },
  uk: { label: 'Ukrainian', file: 'en-ru-uk.tzf', sizeMb: 33.4 },
  es: { label: 'Spanish', file: 'en-es-it-pt.tzf', sizeMb: 32.2 },
  it: { label: 'Italian', file: 'en-es-it-pt.tzf', sizeMb: 32.2 },
  pt: { label: 'Portuguese', file: 'en-es-it-pt.tzf', sizeMb: 32.2 },
  fr: { label: 'French', file: 'fr-de.tzf', sizeMb: 32.3 },
  de: { label: 'German', file: 'fr-de.tzf', sizeMb: 32.3 },
  ar: { label: 'Arabic', file: 'ar.tzf', sizeMb: 31.3 },
  hi: { label: 'Hindi', file: 'hi-mr-ur.tzf', sizeMb: 31.8 },
  zh: { label: 'Chinese (Simplified)', file: 'zh.tzf', sizeMb: 37.2 },
  id: { label: 'Indonesian', file: 'id-ms.tzf', sizeMb: 31.3 },
  ms: { label: 'Malay', file: 'id-ms.tzf', sizeMb: 31.3 },
  ja: { label: 'Japanese', file: 'ja.tzf', sizeMb: 37.0 },
  ko: { label: 'Korean', file: 'ko.tzf', sizeMb: 36.0 },
  vi: { label: 'Vietnamese', file: 'vi.tzf', sizeMb: 35.1 },
  nl: { label: 'Dutch', file: 'nl-sv-no-da-is-af.tzf', sizeMb: 36.5 },
  tr: { label: 'Turkish', file: 'tr-az.tzf', sizeMb: 31.3 },
  pl: { label: 'Polish', file: 'pl-cs-sk.tzf', sizeMb: 31.8 },
};

const SUPPORT_FILES = {
  vad: 'silero_vad.onnx.gz',
  para: 'tinypar.tpar.gz',
};

function withTrailingSlash(url) {
  return url.endsWith('/') ? url : `${url}/`;
}

function abortError() {
  if (typeof DOMException !== 'undefined') return new DOMException('Transcription cancelled.', 'AbortError');
  const error = new Error('Transcription cancelled.');
  error.name = 'AbortError';
  return error;
}

function throwIfAborted(signal) {
  if (signal && signal.aborted) throw abortError();
}

async function gunzip(buffer) {
  const head = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength));
  if (head[0] !== 0x1f || head[1] !== 0x8b) return buffer;
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser cannot decompress gzip. Use a current browser version.');
  }
  const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

async function fetchWithProgress(url, options = {}) {
  const { onProgress, signal, label = 'file' } = options;
  throwIfAborted(signal);
  const response = await fetch(url, { signal, mode: 'cors' });
  if (!response.ok) {
    throw new Error(`Could not download ${label} (HTTP ${response.status}). Check your connection and try again.`);
  }
  const total = Number(response.headers.get('content-length')) || 0;
  if (!response.body || typeof response.body.getReader !== 'function') {
    const buffer = await response.arrayBuffer();
    if (onProgress) onProgress({ loaded: buffer.byteLength, total: total || buffer.byteLength, progress: 1 });
    return buffer;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let loaded = 0;
  for (;;) {
    throwIfAborted(signal);
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    if (onProgress) {
      onProgress({
        loaded,
        total,
        progress: total ? Math.min(1, loaded / total) : null,
      });
    }
  }
  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged.buffer;
}

async function cacheGet(cacheName, url) {
  if (!cacheName || typeof caches === 'undefined') return null;
  try {
    const cache = await caches.open(cacheName);
    const response = await cache.match(url);
    return response ? await response.arrayBuffer() : null;
  } catch {
    return null;
  }
}

async function cachePut(cacheName, url, buffer) {
  if (!cacheName || typeof caches === 'undefined') return;
  try {
    const cache = await caches.open(cacheName);
    await cache.put(
      url,
      new Response(buffer, {
        headers: { 'content-type': 'application/octet-stream', 'x-tinyasr-cache': '1' },
      }),
    );
  } catch {
    // Private browsing or a full quota should not break transcription.
  }
}

/**
 * Decode an audio or video Blob/ArrayBuffer into 16 kHz mono Float32 PCM.
 * Returns { pcm, duration }.
 */
export async function decodeAudio(input) {
  const arrayBuffer = input instanceof Blob ? await input.arrayBuffer() : input;
  if (!arrayBuffer || !arrayBuffer.byteLength) throw new Error('This file has no audio data.');
  const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
  const OfflineContextClass = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  if (!AudioContextClass || !OfflineContextClass) {
    throw new Error('Audio decoding is not supported in this browser.');
  }
  const context = new AudioContextClass();
  try {
    const decoded = await context.decodeAudioData(arrayBuffer.slice(0));
    const duration = decoded.duration;
    const targetRate = 16000;
    const frames = Math.max(1, Math.ceil(duration * targetRate));
    const offline = new OfflineContextClass(1, frames, targetRate);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start(0);
    const rendered = await offline.startRendering();
    const pcm = rendered.getChannelData(0).slice();
    return { pcm, duration };
  } catch (error) {
    if (error && /no audio/i.test(String(error.message))) throw error;
    throw new Error('Could not decode this audio. Try WAV, MP3, M4A or OGG.');
  } finally {
    try {
      await context.close();
    } catch {
      // Ignore close errors.
    }
  }
}

export class TinyASR {
  /**
   * @param {object} options
   * @param {string} [options.wasmUrl] URL of tinyasr.wasm (single threaded build)
   * @param {string} [options.workerUrl] URL of tinyasr-worker.js (defaults to the copy next to this module)
   * @param {string} [options.modelsBase] Base URL for the .tzf model files
   * @param {string} [options.assetsBase] Base URL for silero_vad.onnx.gz and tinypar.tpar.gz
   * @param {string|false} [options.cacheName] Cache Storage name, or false to disable model caching
   */
  constructor(options = {}) {
    const base = typeof document !== 'undefined' ? document.baseURI : import.meta.url;
    this.wasmUrl = options.wasmUrl || new URL('./tinyasr.wasm', base).href;
    this.workerUrl = options.workerUrl || new URL('./tinyasr-worker.js', import.meta.url);
    this.modelsBase = withTrailingSlash(options.modelsBase || DEFAULT_MODELS_BASE);
    this.assetsBase = withTrailingSlash(options.assetsBase || this.modelsBase);
    this.cacheName = options.cacheName === false ? null : options.cacheName || 'tinyasr-models-v1';
    // Greedy decoding matches the TinyASR web demo. Higher beam values were
    // observed to drop the first phrase on short clips, so 1 is the safe default.
    this.beam = Number.isFinite(options.beam) ? options.beam : 1;

    this._worker = null;
    this._initPromise = null;
    this._resolveInit = null;
    this._rejectInit = null;
    this._pending = new Map();
    this._sequence = 0;
    this._loadedModels = new Set();
    this._loadingModels = new Map();
    this._onMessage = this._handleMessage.bind(this);
    this._onError = this._handleWorkerError.bind(this);
  }

  _handleWorkerError(event) {
    const error = new Error(`Speech engine failed to start: ${event.message || 'worker error'}`);
    if (this._rejectInit) this._rejectInit(error);
    for (const pending of this._pending.values()) pending.reject(error);
    this._pending.clear();
  }

  _handleMessage(event) {
    const message = event.data || {};
    if (message.type === 'ready') {
      if (this._resolveInit) this._resolveInit();
      return;
    }
    if (message.type === 'error' && !message.id) {
      const error = new Error(message.text || 'Speech engine error');
      if (this._rejectInit) this._rejectInit(error);
      else if (this._initPromise) this._initPromise = null;
      return;
    }
    const pending = this._pending.get(message.id);
    if (!pending) return;
    if (message.type === 'error') {
      this._pending.delete(message.id);
      pending.reject(new Error(message.text || 'Speech engine error'));
      return;
    }
    if (message.type === 'loaded' || message.type === 'filedone' || message.type === 'cancelled') {
      this._pending.delete(message.id);
      pending.resolve(message);
      return;
    }
    if (pending.onMessage) pending.onMessage(message);
  }

  _ensureWorker() {
    if (this._worker) return this._worker;
    if (typeof Worker === 'undefined') throw new Error('Web Workers are not available in this browser.');
    this._worker = new Worker(this.workerUrl, { type: 'module' });
    this._worker.addEventListener('message', this._onMessage);
    this._worker.addEventListener('error', this._onError);
    return this._worker;
  }

  /** Start the WebAssembly engine and load the small support models. */
  async init(onProgress) {
    if (this._initPromise) return this._initPromise;
    this._initPromise = (async () => {
      const worker = this._ensureWorker();
      const report = (phaseProgress) =>
        onProgress && onProgress({ phase: 'engine', ...phaseProgress });
      report({ progress: 0 });
      const [wasm, vad, para] = await Promise.all([
        fetchWithProgress(this.wasmUrl, { signal: undefined, label: 'speech engine' }),
        fetchWithProgress(`${this.assetsBase}${SUPPORT_FILES.vad}`, { label: 'voice detector' }).then(gunzip),
        fetchWithProgress(`${this.assetsBase}${SUPPORT_FILES.para}`, { label: 'paragraph model' })
          .then(gunzip)
          .catch(() => null),
      ]);
      report({ progress: 1 });
      const ready = new Promise((resolve, reject) => {
        this._resolveInit = resolve;
        this._rejectInit = reject;
      });
      const transfer = [wasm, vad];
      if (para) transfer.push(para);
      worker.postMessage({ type: 'init', wasm, vad, para }, transfer);
      await ready;
      this._resolveInit = null;
      this._rejectInit = null;
    })().catch((error) => {
      this._initPromise = null;
      throw error;
    });
    return this._initPromise;
  }

  /** Download, decompress and load a model for a language code (or a .tzf file name). */
  async loadModel(language = 'en', options = {}) {
    const info = LANGUAGES[language];
    const file = info ? info.file : String(language);
    if (!file.endsWith('.tzf')) {
      throw new Error(`Unknown language "${language}". Pass a language code or a .tzf model file name.`);
    }
    await this.init(options.onProgress);
    if (this._loadedModels.has(file)) {
      if (options.onProgress) {
        options.onProgress({ phase: 'download', file, progress: 1, cached: true, loaded: 0, total: 0 });
      }
      return file;
    }
    if (this._loadingModels.has(file)) return this._loadingModels.get(file);

    const task = (async () => {
      const url = `${this.modelsBase}${file}.gz`;
      const report = (update) =>
        options.onProgress && options.onProgress({ phase: 'download', file, ...update });
      let gz = await cacheGet(this.cacheName, url);
      if (gz) {
        report({ progress: 1, cached: true, loaded: gz.byteLength, total: gz.byteLength });
      } else {
        report({ progress: 0, cached: false, loaded: 0, total: 0 });
        gz = await fetchWithProgress(url, {
          label: `${info ? info.label : file} speech model`,
          signal: options.signal,
          onProgress: (update) => report({ ...update, cached: false }),
        });
        await cachePut(this.cacheName, url, gz);
      }
      throwIfAborted(options.signal);
      const buffer = await gunzip(gz);
      const worker = this._ensureWorker();
      const id = ++this._sequence;
      const loaded = new Promise((resolve, reject) => {
        this._pending.set(id, { resolve, reject });
      });
      worker.postMessage({ type: 'model', id, file, buf: buffer }, [buffer]);
      await loaded;
      this._loadedModels.add(file);
      return file;
    })().finally(() => {
      this._loadingModels.delete(file);
    });

    this._loadingModels.set(file, task);
    return task;
  }

  /**
   * Transcribe audio input.
   * @param {Blob|File|ArrayBuffer|Float32Array} input Raw audio data, or 16 kHz mono PCM if {decode:false}
   * @param {object} options
   * @param {string} [options.language='en']
   * @param {number} [options.beam]
   * @param {boolean} [options.decode=true]
   * @param {function} [options.onProgress] Receives {phase, progress, words?, text?}
   * @param {AbortSignal} [options.signal]
   * @returns {Promise<{words: Array, text: string, duration: number, language: string, rtf: number, elapsed: number}>}
   */
  async transcribe(input, options = {}) {
    const {
      language = 'en',
      beam = this.beam,
      decode = true,
      onProgress,
      signal,
    } = options;
    throwIfAborted(signal);
    let pcm;
    let duration = 0;
    if (decode) {
      if (onProgress) onProgress({ phase: 'decode', progress: 0 });
      const decoded = await decodeAudio(input);
      pcm = decoded.pcm;
      duration = decoded.duration;
      throwIfAborted(signal);
    } else if (input instanceof Float32Array) {
      pcm = input;
      duration = pcm.length / 16000;
    } else {
      throw new Error('With decode:false, input must be a Float32Array of 16 kHz mono audio.');
    }
    if (!pcm.length) throw new Error('No audio was found in this file.');

    const file = await this.loadModel(language, { onProgress, signal });
    throwIfAborted(signal);

    const worker = this._ensureWorker();
    const id = ++this._sequence;
    const words = [];
    let latestProgress = 0;
    let text = '';
    const startedAt = performance.now();

    const resultPromise = new Promise((resolve, reject) => {
      this._pending.set(id, {
        resolve,
        reject,
        onMessage: (message) => {
          if (message.type === 'events') {
            let changed = false;
            for (const event of message.ev || []) {
              if (event && event.type === 'commit' && Array.isArray(event.words)) {
                words.push(...event.words);
                changed = true;
              }
            }
            if (changed) text = joinWords(words);
            if (onProgress && (changed || message.ev)) {
              onProgress({ phase: 'transcribe', progress: latestProgress, words: words.slice(), text });
            }
          } else if (message.type === 'progress') {
            latestProgress = message.done;
            if (onProgress) {
              onProgress({ phase: 'transcribe', progress: message.done, words: words.slice(), text });
            }
          }
        },
      });
    });

    const onAbort = () => {
      const pending = this._pending.get(id);
      if (!pending) return;
      this._pending.delete(id);
      pending.reject(abortError());
      try {
        worker.postMessage({ type: 'cancel', id });
      } catch {
        // Worker is already gone.
      }
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    try {
      const payload = pcm.slice();
      worker.postMessage({ type: 'file', id, file, lang: language, x: payload, beam }, [payload.buffer]);
      const done = await resultPromise;
      if (done.type === 'cancelled') throw abortError();
      const textNow = joinWords(words);
      return {
        words,
        text: textNow,
        duration: done.duration || duration,
        language: done.lang || language,
        rtf: done.rtf || 0,
        elapsed: (performance.now() - startedAt) / 1000,
      };
    } finally {
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  /** Release the worker and its WebAssembly memory. */
  terminate() {
    if (this._worker) {
      this._worker.removeEventListener('message', this._onMessage);
      this._worker.removeEventListener('error', this._onError);
      this._worker.terminate();
    }
    this._worker = null;
    this._initPromise = null;
    this._loadedModels.clear();
    for (const pending of this._pending.values()) pending.reject(abortError());
    this._pending.clear();
  }
}

export default TinyASR;
