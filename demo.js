import { TinyASR, LANGUAGES } from './src/tinyasr.js';
import './src/captioned-audio.js';

const $ = (id) => document.getElementById(id);

const samplePlayer = $('sample-player');
const resultPlayer = $('result-player');
const statusEl = $('status');
const progressEl = $('progress');
const form = $('transcribe-form');
const fileInput = $('audio-file');
const languageSelect = $('language');
const transcribeButton = $('transcribe-file');
const cancelButton = $('cancel');
const output = $('output');
const recordStart = $('record-start');
const recordStop = $('record-stop');
const recordTimer = $('record-timer');

// Load the sample recording and its precomputed word timestamps.
samplePlayer.setAttribute('src', './sample/demo.m4a');
fetch('./sample/demo.words.json')
  .then((response) => (response.ok ? response.json() : null))
  .then((words) => {
    if (Array.isArray(words) && words.length) samplePlayer.setWords(words);
  })
  .catch(() => {});

let engine = null;
let selectedFile = null;
let busy = false;
let controller = null;
let recording = null;
let resultUrl = null;

function getEngine() {
  if (!engine) {
    engine = new TinyASR({
      wasmUrl: new URL('./wasm/tinyasr.wasm', import.meta.url).href,
      workerUrl: new URL('./src/tinyasr-worker.js', import.meta.url).href,
    });
  }
  return engine;
}

function setStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.classList.toggle('error', Boolean(isError));
}

function formatMb(bytes) {
  return `${(Number(bytes || 0) / 1e6).toFixed(1)} MB`;
}

function updateControls() {
  fileInput.disabled = busy;
  languageSelect.disabled = busy;
  transcribeButton.disabled = busy || !selectedFile;
  cancelButton.hidden = !busy;
  recordStart.disabled = busy || Boolean(recording);
  recordStop.disabled = busy || !recording;
}

function setBusy(value) {
  busy = value;
  updateControls();
}

function replaceResultUrl(blob) {
  if (resultUrl) URL.revokeObjectURL(resultUrl);
  resultUrl = URL.createObjectURL(blob);
  resultPlayer.setAttribute('src', resultUrl);
}

function formatClock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

async function runTranscription(blob, name, language) {
  if (busy) return;
  controller = new AbortController();
  setBusy(true);
  progressEl.hidden = false;
  progressEl.value = 0;
  progressEl.removeAttribute('value');

  const stem = name.replace(/\.[^.]+$/, '') || 'recording';
  replaceResultUrl(blob);
  resultPlayer.setAttribute('filename', stem);
  resultPlayer.setAttribute('label', name);
  resultPlayer.setWords([]);
  output.hidden = true;

  const languageLabel = LANGUAGES[language] ? LANGUAGES[language].label : language;
  let revealed = false;

  try {
    const result = await getEngine().transcribe(blob, {
      language,
      signal: controller.signal,
      onProgress: (event) => {
        if (event.phase === 'engine') {
          setStatus('Starting the speech engine on this device...');
          progressEl.removeAttribute('value');
        } else if (event.phase === 'download') {
          if (event.cached) {
            setStatus(`Using the cached ${languageLabel} speech model.`);
            progressEl.value = 1;
          } else {
            const pct = event.progress != null ? ` (${Math.round(event.progress * 100)}%)` : '';
            const size = event.loaded
              ? `: ${formatMb(event.loaded)}${event.total ? ` of ${formatMb(event.total)}` : ''}`
              : '';
            setStatus(`Downloading the ${languageLabel} speech model, one time only${size}${pct}...`);
            if (event.progress != null) progressEl.value = event.progress;
            else progressEl.removeAttribute('value');
          }
        } else if (event.phase === 'decode') {
          setStatus('Decoding the audio...');
          progressEl.removeAttribute('value');
        } else if (event.phase === 'transcribe') {
          if (event.progress != null && event.progress > 0) {
            progressEl.value = event.progress;
            setStatus(`Transcribing on this device... ${Math.round(event.progress * 100)}%`);
          } else {
            progressEl.removeAttribute('value');
            setStatus('Transcribing on this device...');
          }
          if (event.words && event.words.length) {
            if (!revealed) {
              revealed = true;
              output.hidden = false;
            }
            resultPlayer.setWords(event.words);
          }
        }
      },
    });

    resultPlayer.setWords(result.words);
    resultPlayer.setAttribute('filename', stem);
    output.hidden = result.words.length === 0;
    progressEl.value = 1;
    const speed = result.rtf > 0 ? `, ${(1 / result.rtf).toFixed(1)} times faster than real time` : '';
    setStatus(
      `Done in ${result.elapsed.toFixed(1)} seconds${speed}. ${result.words.length} words with timestamps. Click any word or timestamp to jump.`,
    );
  } catch (error) {
    if (error && error.name === 'AbortError') {
      setStatus('Transcription cancelled. You can try again.');
    } else {
      console.error(error);
      setStatus(`Could not transcribe this recording: ${error.message || error}`, true);
    }
  } finally {
    controller = null;
    setBusy(false);
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!selectedFile || busy) return;
  runTranscription(selectedFile, selectedFile.name, languageSelect.value);
});

fileInput.addEventListener('change', () => {
  selectedFile = fileInput.files && fileInput.files[0] ? fileInput.files[0] : null;
  updateControls();
  if (selectedFile) {
    setStatus(`Selected ${selectedFile.name} (${formatMb(selectedFile.size)}). Ready to transcribe on this device.`);
  } else {
    setStatus('Ready. Choose a file or record something to begin.');
  }
});

cancelButton.addEventListener('click', () => {
  if (controller) controller.abort();
});

recordStart.addEventListener('click', async () => {
  if (busy || recording) return;
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
      throw new Error('Recording is not supported in this browser. Upload an audio file instead.');
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const chunks = [];
    const recorder = new MediaRecorder(stream);
    recording = {
      stream,
      recorder,
      chunks,
      startedAt: performance.now(),
      timer: 0,
    };
    recorder.addEventListener('dataavailable', (event) => {
      if (event.data && event.data.size) chunks.push(event.data);
    });
    recorder.addEventListener('stop', () => {
      const finished = recording;
      if (!finished) return;
      clearInterval(finished.timer);
      finished.stream.getTracks().forEach((track) => track.stop());
      recording = null;
      recordTimer.textContent = '00:00';
      recordTimer.classList.remove('active');
      updateControls();

      const mime = finished.recorder.mimeType || 'audio/webm';
      const blob = new Blob(finished.chunks, { type: mime });
      if (!blob.size) {
        setStatus('No audio was recorded. Check your microphone and try again.', true);
        return;
      }
      const extension = mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm';
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      runTranscription(blob, `voice-note-${stamp}.${extension}`, languageSelect.value);
    });
    recorder.start();
    recordTimer.textContent = '00:00';
    recordTimer.classList.add('active');
    recording.timer = setInterval(() => {
      if (!recording) return;
      recordTimer.textContent = formatClock(performance.now() - recording.startedAt);
    }, 250);
    setStatus('Recording. Press Stop and transcribe when you are done.');
    updateControls();
  } catch (error) {
    setStatus(`Could not start recording: ${error.message || error}`, true);
    if (recording) {
      clearInterval(recording.timer);
      recording.stream.getTracks().forEach((track) => track.stop());
      recording = null;
      updateControls();
    }
  }
});

recordStop.addEventListener('click', () => {
  if (recording) recording.recorder.stop();
});

updateControls();
