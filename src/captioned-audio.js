/**
 * <captioned-audio> custom element
 * An accessible audio player paired with a clickable, word-level transcript.
 * Zero dependencies, Shadow DOM, keyboard friendly, export to SRT and WebVTT.
 */
import {
  formatClock,
  formatTimestamp,
  findActiveWord,
  groupIntoCues,
  isBreakToken,
  joinWords,
  normalizeCues,
  normalizeWords,
  slugify,
  toSRT,
  toVTT,
} from './core.js';

const escapeHtml = (value) =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const COMPACT = /[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3000-\u30ff\u4e00-\u9fff\uac00-\ud7af]/;

const STYLES = `
:host {
  --ca-bg: #fffdf8;
  --ca-panel: #f6f2e9;
  --ca-ink: #1f1d1a;
  --ca-muted: #5b564d;
  --ca-line: #d7d0c2;
  --ca-accent: #0f5c4b;
  --ca-accent-ink: #ffffff;
  --ca-accent-soft: #e2f0eb;
  --ca-radius: 16px;
  display: block;
  color: var(--ca-ink);
  font: 1rem/1.55 system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
.ca {
  background: var(--ca-bg);
  border: 1px solid var(--ca-line);
  border-radius: var(--ca-radius);
  padding: 1rem;
  display: grid;
  gap: 0.85rem;
}
.ca:focus-within { box-shadow: 0 0 0 3px var(--ca-accent-soft); }
audio {
  width: 100%;
  display: block;
  border-radius: 10px;
  background: var(--ca-panel);
}
.toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 0.75rem;
  justify-content: space-between;
}
.toolbar-group { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
button {
  font: inherit;
  color: var(--ca-ink);
  background: var(--ca-bg);
  border: 1px solid var(--ca-line);
  border-radius: 999px;
  padding: 0.4rem 0.85rem;
  min-height: 2.25rem;
  cursor: pointer;
}
button:hover { border-color: var(--ca-accent); background: var(--ca-accent-soft); }
button:focus-visible, input:focus-visible {
  outline: 3px solid var(--ca-accent);
  outline-offset: 2px;
}
.follow {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  color: var(--ca-muted);
  font-size: 0.9rem;
  white-space: nowrap;
}
.follow input { width: 1.05rem; height: 1.05rem; accent-color: var(--ca-accent); }
.transcript {
  max-height: 22rem;
  overflow: auto;
  display: grid;
  gap: 0.35rem;
  padding: 0.25rem;
  border: 1px solid var(--ca-line);
  border-radius: 12px;
  background: var(--ca-panel);
  scrollbar-gutter: stable;
}
.cue {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.65rem;
  align-items: start;
  padding: 0.3rem 0.4rem;
  border-radius: 8px;
  scroll-margin-block: 3rem;
}
.cue.active { background: var(--ca-accent-soft); }
.stamp {
  font-variant-numeric: tabular-nums;
  font-size: 0.82rem;
  padding: 0.2rem 0.55rem;
  min-height: 1.9rem;
  color: var(--ca-accent);
  border-color: transparent;
  background: transparent;
}
.stamp:hover { background: var(--ca-accent-soft); border-color: var(--ca-accent); }
.text { overflow-wrap: anywhere; }
.w { border-radius: 4px; padding: 0.02em 0.04em; cursor: pointer; }
.w:hover { background: var(--ca-accent-soft); }
.w.active {
  background: var(--ca-accent);
  color: var(--ca-accent-ink);
  font-weight: 700;
  text-decoration: underline;
  text-decoration-thickness: 2px;
  text-underline-offset: 3px;
}
.empty { margin: 0; color: var(--ca-muted); padding: 0.75rem; }
.status { margin: 0; min-height: 1.2em; color: var(--ca-muted); font-size: 0.9rem; }
@media (prefers-reduced-motion: reduce) {
  * { scroll-behavior: auto !important; }
}
@media (forced-colors: active) {
  .w.active { outline: 2px solid CanvasText; }
}
`;

export class CaptionedAudio extends HTMLElement {
  static get observedAttributes() {
    return ['src', 'label', 'filename', 'hide-export', 'follow'];
  }

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._words = [];
    this._cues = [];
    this._cuesFromWords = false;
    this._activeWord = -1;
    this._activeCue = -1;
    this._raf = 0;
    this._connected = false;
    this._build();
  }

  connectedCallback() {
    this._connected = true;
    this._syncSrc();
    this._updateTranscriptLabel();
    this._render();
  }

  disconnectedCallback() {
    this._connected = false;
    this._stopLoop();
  }

  attributeChangedCallback(name, oldValue, newValue) {
    if (!this._connected || oldValue === newValue) return;
    if (name === 'src') this._syncSrc();
    if (name === 'label') this._updateTranscriptLabel();
    if (name === 'follow') {
      const follow = this._followInput;
      if (follow) follow.checked = !['false', '0', 'off'].includes(String(newValue).toLowerCase());
    }
    if (name === 'hide-export') this._render();
    if (name === 'label' && this._audio) {
      this._audio.setAttribute('aria-label', newValue || 'Audio recording');
    }
  }

  /** Normalized word list. Setting words rebuilds the cues automatically. */
  get words() {
    return this._words;
  }

  set words(value) {
    this.setWords(value);
  }

  /** Explicit cues. Setting cues overrides grouping from words. */
  get cues() {
    return this._cues;
  }

  set cues(value) {
    this.setCues(value);
  }

  /** Set word timestamps (TinyASR words or objects with text, start, end, join). */
  setWords(value) {
    this._words = normalizeWords(value);
    this._cuesFromWords = true;
    this._cues = groupIntoCues(this._words);
    this._activeWord = -1;
    this._activeCue = -1;
    this._render();
    this._emit('captionsready', { cues: this._cues, words: this._words });
  }

  /** Set explicit cues (objects with start, end, text). */
  setCues(value) {
    this._words = [];
    this._cuesFromWords = false;
    this._cues = normalizeCues(value);
    this._activeWord = -1;
    this._activeCue = -1;
    this._render();
    this._emit('captionsready', { cues: this._cues, words: [] });
  }

  /** Longest known time in seconds from cues or words. */
  get duration() {
    const cueEnd = this._cues.reduce((max, cue) => Math.max(max, cue.end), 0);
    const wordEnd = this._words.reduce((max, word) => Math.max(max, word.end || word.start), 0);
    const audioDuration = this._audio && Number.isFinite(this._audio.duration) ? this._audio.duration : 0;
    return Math.max(cueEnd, wordEnd, audioDuration, 0);
  }

  getSRT() {
    return toSRT(this._cues.length ? this._cues : this._words);
  }

  getVTT() {
    return toVTT(this._cues.length ? this._cues : this._words);
  }

  getTranscriptText() {
    if (this._cues.length) return this._cues.map((cue) => cue.text).join('\n');
    return joinWords(this._words);
  }

  /** Seek the audio element and optionally start playback. */
  seek(seconds, options = {}) {
    if (!this._audio || !this._audio.getAttribute('src')) return;
    const target = Math.max(0, Number(seconds) || 0);
    try {
      this._audio.currentTime = target;
    } catch {
      return;
    }
    if (options.play !== false) {
      const playing = this._audio.play();
      if (playing && typeof playing.catch === 'function') playing.catch(() => {});
    }
    this._updateActive();
  }

  _emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  }

  _build() {
    const style = document.createElement('style');
    style.textContent = STYLES;

    const wrap = document.createElement('div');
    wrap.className = 'ca';

    const player = document.createElement('div');
    const audio = document.createElement('audio');
    audio.controls = true;
    audio.preload = 'metadata';
    audio.setAttribute('aria-label', this.getAttribute('label') || 'Audio recording');
    audio.addEventListener('loadedmetadata', () => this._syncLabel());
    audio.addEventListener('timeupdate', () => this._updateActive());
    audio.addEventListener('seeked', () => this._updateActive());
    audio.addEventListener('play', () => this._startLoop());
    audio.addEventListener('pause', () => this._stopLoop());
    audio.addEventListener('ended', () => this._stopLoop());
    player.append(audio);
    this._audio = audio;

    const toolbar = document.createElement('div');
    toolbar.className = 'toolbar';
    const followLabel = document.createElement('label');
    followLabel.className = 'follow';
    const followInput = document.createElement('input');
    followInput.type = 'checkbox';
    followInput.checked = !['false', '0', 'off'].includes(String(this.getAttribute('follow') || '').toLowerCase());
    followInput.addEventListener('change', () => {
      if (!followInput.checked) return;
      this._revealCue(this._activeCue, true);
    });
    followLabel.append(followInput, document.createTextNode('Follow playback'));
    this._followInput = followInput;

    const exportsWrap = document.createElement('div');
    exportsWrap.className = 'toolbar-group';
    this._copyButton = this._makeButton('Copy text', () => this._copyText());
    this._srtButton = this._makeButton('Download SRT', () => this._download('srt'));
    this._vttButton = this._makeButton('Download VTT', () => this._download('vtt'));
    exportsWrap.append(this._copyButton, this._srtButton, this._vttButton);
    this._exportsWrap = exportsWrap;
    toolbar.append(followLabel, exportsWrap);

    const transcript = document.createElement('div');
    transcript.className = 'transcript';
    transcript.setAttribute('role', 'region');
    transcript.setAttribute('aria-label', 'Transcript');
    transcript.setAttribute('tabindex', '0');
    transcript.addEventListener('click', (event) => this._onTranscriptClick(event));
    this._transcript = transcript;

    const status = document.createElement('p');
    status.className = 'status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    this._status = status;

    wrap.append(player, toolbar, transcript, status);
    this.shadowRoot.append(style, wrap);
  }

  _makeButton(label, handler) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', handler);
    return button;
  }

  _syncSrc() {
    const src = this.getAttribute('src');
    if (!this._audio) return;
    if (src) {
      if (this._audio.getAttribute('src') !== src) {
        this._audio.setAttribute('src', src);
        this._audio.load();
      }
      if (this.getAttribute('label')) this._audio.setAttribute('aria-label', this.getAttribute('label'));
      else this._audio.setAttribute('aria-label', 'Audio recording');
    } else {
      this._audio.removeAttribute('src');
      this._audio.load();
    }
  }

  _updateTranscriptLabel() {
    if (!this._transcript) return;
    const label = this.getAttribute('label');
    this._transcript.setAttribute('aria-label', label ? `Transcript for ${label}` : 'Transcript');
  }

  _syncLabel() {
    if (this.getAttribute('label')) return;
    const duration = this._audio.duration;
    if (Number.isFinite(duration)) {
      this._audio.setAttribute('aria-label', `Audio recording, ${formatClock(duration)}`);
    }
  }

  _render() {
    if (!this._transcript) return;
    const cues = this._cues;
    const hasAudio = Boolean(this.getAttribute('src'));
    const hasCaptions = cues.length > 0;

    this._followWrap = this._followWrap || this._followInput.parentElement;
    this._followWrap.hidden = !hasCaptions;
    this._exportsWrap.hidden = !hasCaptions;
    if (this.hasAttribute('hide-export')) this._exportsWrap.hidden = true;

    if (!hasCaptions) {
      this._transcript.innerHTML =
        '<p class="empty">No transcript yet. Add word timestamps or cues to show captions here.</p>';
      return;
    }

    let wordCursor = 0;
    const cueHtml = cues
      .map((cue, cueIndex) => {
        let inner = '';
        if (this._cuesFromWords && cue.words && cue.words.length) {
          const expected = cue.words.filter((word) => !isBreakToken(word)).length;
          let produced = 0;
          let previousCompact = false;
          while (produced < expected && wordCursor < this._words.length) {
            const word = this._words[wordCursor];
            if (isBreakToken(word)) {
              wordCursor += 1;
              continue;
            }
            const compact = COMPACT.test(word.text);
            const needsSpace =
              produced > 0 && !word.join && !compact && !previousCompact;
            if (needsSpace) inner += ' ';
            inner += `<span class="w" data-wi="${wordCursor}">${escapeHtml(word.text)}</span>`;
            previousCompact = compact;
            produced += 1;
            wordCursor += 1;
          }
        } else {
          inner = escapeHtml(cue.text);
        }
        const stamp = hasAudio
          ? `<button class="stamp" type="button" data-cue="${cueIndex}" aria-label="Play from ${formatClock(cue.start)}">${formatClock(cue.start)}</button>`
          : `<span class="stamp" aria-hidden="true">${formatClock(cue.start)}</span>`;
        return `<div class="cue" data-cue="${cueIndex}">${stamp}<span class="text">${inner}</span></div>`;
      })
      .join('');
    this._transcript.innerHTML = cueHtml;
    this._activeWord = -1;
    this._activeCue = -1;
    this._updateActive();
  }

  _onTranscriptClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const stamp = target.closest('button.stamp');
    if (stamp) {
      const cueIndex = Number(stamp.dataset.cue);
      const cue = this._cues[cueIndex];
      if (cue) this.seek(cue.start);
      return;
    }
    const wordEl = target.closest('.w');
    if (wordEl && this._audio && this._audio.getAttribute('src')) {
      const index = Number(wordEl.dataset.wi);
      const word = this._words[index];
      if (word) this.seek(word.start);
    } else if (target.closest('.cue') && this._audio && this._audio.getAttribute('src')) {
      const cueEl = target.closest('.cue');
      const cue = this._cues[Number(cueEl.dataset.cue)];
      if (cue) this.seek(cue.start);
    }
  }

  _startLoop() {
    this._stopLoop();
    const tick = () => {
      this._updateActive();
      if (!this._audio.paused && !this._audio.ended) {
        this._raf = requestAnimationFrame(tick);
      }
    };
    this._raf = requestAnimationFrame(tick);
  }

  _stopLoop() {
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
  }

  _updateActive() {
    if (!this._audio) return;
    const time = this._audio.currentTime || 0;

    let cueIndex = -1;
    for (let i = 0; i < this._cues.length; i += 1) {
      const cue = this._cues[i];
      if (time >= cue.start && time <= cue.end + 0.15) {
        cueIndex = i;
        break;
      }
      if (cue.start > time) break;
    }
    // Hold the last cue briefly after it ends for readability.
    if (cueIndex === -1 && time > 0 && this._cues.length) {
      for (let i = this._cues.length - 1; i >= 0; i -= 1) {
        if (this._cues[i].start <= time) {
          if (time <= this._cues[i].end + 0.5) cueIndex = i;
          break;
        }
      }
    }
    if (cueIndex !== this._activeCue) {
      if (this._activeCue >= 0) {
        const previous = this._transcript.querySelector(`.cue[data-cue="${this._activeCue}"]`);
        if (previous) previous.classList.remove('active');
      }
      this._activeCue = cueIndex;
      if (cueIndex >= 0) {
        const current = this._transcript.querySelector(`.cue[data-cue="${cueIndex}"]`);
        if (current) current.classList.add('active');
        this._revealCue(cueIndex, false);
      }
    }

    if (this._cuesFromWords && this._words.length) {
      const index = findActiveWord(this._words, time);
      if (index !== this._activeWord) {
        if (this._activeWord >= 0) {
          const previous = this._transcript.querySelector(`.w[data-wi="${this._activeWord}"]`);
          if (previous) previous.classList.remove('active');
        }
        this._activeWord = index;
        if (index >= 0) {
          const current = this._transcript.querySelector(`.w[data-wi="${index}"]`);
          if (current) current.classList.add('active');
        }
        this._emit('wordchange', {
          index,
          word: index >= 0 ? this._words[index] : null,
          time,
        });
      }
    }
  }

  _revealCue(cueIndex, force) {
    if (cueIndex < 0) return;
    if (!force && !(this._followInput && this._followInput.checked)) return;
    const cueEl = this._transcript.querySelector(`.cue[data-cue="${cueIndex}"]`);
    if (!cueEl) return;
    const container = this._transcript;
    if (container.scrollHeight <= container.clientHeight + 4) return;
    const top = cueEl.offsetTop - container.offsetTop;
    const bottom = top + cueEl.offsetHeight;
    if (force || top < container.scrollTop || bottom > container.scrollTop + container.clientHeight) {
      container.scrollTop = Math.max(0, top - container.clientHeight / 3);
    }
  }

  _filename(extension) {
    const stem = slugify(this.getAttribute('filename') || this.getAttribute('label') || 'captions', 'captions');
    return `${stem}.${extension}`;
  }

  _download(extension) {
    const content = extension === 'srt' ? this.getSRT() : this.getVTT();
    if (!content || !content.trim()) {
      this._announce('Nothing to download yet.');
      return;
    }
    const mime = extension === 'srt' ? 'application/x-subrip' : 'text/vtt';
    const blob = new Blob([content], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = this._filename(extension);
    link.hidden = true;
    this.shadowRoot.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    this._announce(`${extension.toUpperCase()} downloaded.`);
  }

  async _copyText() {
    const text = this.getTranscriptText();
    if (!text) {
      this._announce('Nothing to copy yet.');
      return;
    }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        this.shadowRoot.append(area);
        area.select();
        const ok = document.execCommand && document.execCommand('copy');
        area.remove();
        if (!ok) throw new Error('Copy unavailable');
      }
      this._announce('Transcript copied to the clipboard.');
    } catch {
      this._announce('Could not copy automatically. Select the transcript text instead.');
    }
  }

  _announce(message) {
    if (this._status) this._status.textContent = message;
  }
}

if (typeof customElements !== 'undefined' && !customElements.get('captioned-audio')) {
  customElements.define('captioned-audio', CaptionedAudio);
}

export default CaptionedAudio;
