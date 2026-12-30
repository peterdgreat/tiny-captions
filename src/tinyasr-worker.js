/**
 * TinyASR worker (single threaded WebAssembly build).
 * Protocol is intentionally small so the library can also be used from a custom worker.
 *
 * in:  {type:"init", wasm}
 *      {type:"model", file, buf}
 *      {type:"file", id, file, lang, x: Float32Array(16 kHz mono), beam?}
 *      {type:"cancel", id}
 * out: {type:"ready"}
 *      {type:"loaded", file, ms}
 *      {type:"events", id, ev}
 *      {type:"progress", id, done}
 *      {type:"filedone", id, rtf, lang, duration}
 *      {type:"cancelled", id}
 *      {type:"error", id?, text}
 */

let x = null;
let MEM = null;
let VAD = null;
let PARA = null;
const models = {};
const cancelled = new Set();

const mem = () => new Uint8Array(MEM.buffer);

function str(pointer) {
  if (!pointer) return null;
  const bytes = mem();
  let end = pointer;
  while (bytes[end]) end += 1;
  return new TextDecoder().decode(bytes.slice(pointer, end));
}

function put(bytes) {
  const pointer = x.tinyasr_alloc(bytes.length);
  mem().set(bytes, pointer);
  return [pointer, bytes.length];
}

function cstr(text) {
  return put(new TextEncoder().encode(`${text}\0`));
}

function free(handle) {
  if (handle) x.tinyasr_dealloc(handle[0], handle[1]);
}

function withPcm(samples, callback) {
  const pointer = x.tinyasr_alloc(samples.length * 4);
  new Float32Array(MEM.buffer, pointer, samples.length).set(samples);
  try {
    return callback(pointer);
  } finally {
    x.tinyasr_dealloc(pointer, samples.length * 4);
  }
}

function loadModel(file, buffer) {
  if (models[file]) return;
  const audio = put(new Uint8Array(buffer));
  const vad = put(VAD);
  const err = x.tinyasr_alloc(256);
  const model = x.tinyasr_load(audio[0], audio[1], vad[0], vad[1], err, 256);
  free(audio);
  free(vad);
  const message = str(err);
  x.tinyasr_dealloc(err, 256);
  if (!model) throw new Error(message || `Could not load ${file}`);
  if (PARA) {
    const para = put(PARA);
    const perr = x.tinyasr_alloc(256);
    x.tinyasr_set_para(model, para[0], para[1], perr, 256);
    free(para);
    x.tinyasr_dealloc(perr, 256);
  }
  models[file] = model;
}

function createFile(file, lang, beam) {
  const language = cstr(lang || '');
  const err = x.tinyasr_alloc(512);
  mem()[err] = 0;
  const handle = x.tinyasr_file_new(models[file], language[0], beam, err, 512);
  const message = str(err);
  free(language);
  x.tinyasr_dealloc(err, 512);
  if (!handle) throw new Error(message || 'Could not start recognition');
  return handle;
}

async function transcribeFile(message) {
  const { id, file, lang, beam } = message;
  const pcm = message.x;
  const total = pcm.length / 16000;
  const startedAt = performance.now();
  const handle = createFile(file, lang, Number.isFinite(beam) && beam > 0 ? beam : 1);

  const drain = () => {
    for (let result; (result = x.tinyasr_file_next(handle));) {
      const words = JSON.parse(str(result));
      postMessage({ type: 'events', id, ev: [{ type: 'commit', words }] });
    }
  };

  try {
    for (let offset = 0; offset < pcm.length; offset += 80000) {
      // Yield so a cancel message can be handled between chunks.
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (cancelled.has(id)) {
        cancelled.delete(id);
        x.tinyasr_file_free(handle);
        postMessage({ type: 'cancelled', id });
        return;
      }
      const chunk = pcm.subarray(offset, Math.min(offset + 80000, pcm.length));
      withPcm(chunk, (pointer) => x.tinyasr_file_push(handle, pointer, chunk.length));
      drain();
      postMessage({
        type: 'progress',
        id,
        done: total > 0 ? Math.min(1, x.tinyasr_file_position(handle) / total) : 1,
      });
    }
    x.tinyasr_file_finish(handle);
    drain();
    const detected = str(x.tinyasr_file_lang(handle));
    x.tinyasr_file_free(handle);
    postMessage({
      type: 'filedone',
      id,
      rtf: (performance.now() - startedAt) / 1000 / Math.max(total, 0.001),
      lang: detected || lang,
      duration: total,
    });
  } catch (error) {
    try {
      x.tinyasr_file_free(handle);
    } catch {
      // The handle may already be freed.
    }
    throw error;
  }
}

self.onmessage = async (event) => {
  const message = event.data || {};
  const id = message.id;
  try {
    if (message.type === 'init') {
      const instance = await WebAssembly.instantiate(message.wasm, {
        env: { now: () => performance.now() / 1000 },
      });
      const exports = instance.instance ? instance.instance.exports : instance.exports;
      x = exports;
      MEM = exports.memory;
      VAD = new Uint8Array(message.vad);
      PARA = message.para ? new Uint8Array(message.para) : null;
      postMessage({ type: 'ready' });
    } else if (message.type === 'model') {
      const startedAt = performance.now();
      loadModel(message.file, message.buf);
      postMessage({ type: 'loaded', id, file: message.file, ms: performance.now() - startedAt });
    } else if (message.type === 'cancel') {
      cancelled.add(message.id);
    } else if (message.type === 'file') {
      await transcribeFile(message);
    } else {
      throw new Error(`Unknown message type: ${message.type}`);
    }
  } catch (error) {
    postMessage({
      type: 'error',
      id,
      text: String((error && error.message) || error),
    });
  }
};
