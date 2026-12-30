/**
 * tiny-captions core
 * Pure helpers for word timestamps, caption cues, SRT/WebVTT export and Markdown notes.
 * No DOM APIs are used here, so the same code runs in browsers, workers and Node.
 */

export const VERSION = '1.0.0';

const NEWLINE_TOKEN = /^\n+$/;
const SENTENCE_END = /[.!?…。？！]["'”’)\]]*$/;
const CLAUSE_END = /[,;:，；：]["'”’)\]]*$/;
const COMPACT_SCRIPT = /[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3000-\u30ff\u4e00-\u9fff\uac00-\ud7af]/;

/**
 * Turn loose input into a clean, sorted word list.
 * Accepts an array of word objects, an object with a `words` array, or a JSON string.
 * Word objects may use `text` or `word`; `start`/`end` are in seconds.
 * Missing timings are filled so every word has a usable start and end.
 */
export function normalizeWords(input) {
  let source = input;
  if (typeof source === 'string') {
    try {
      source = JSON.parse(source);
    } catch {
      source = [];
    }
  }
  if (source && !Array.isArray(source) && Array.isArray(source.words)) source = source.words;
  if (!Array.isArray(source)) return [];

  const words = [];
  let cursor = 0;
  for (const raw of source) {
    if (raw == null) continue;
    if (typeof raw === 'string') {
      const text = raw;
      if (!text) continue;
      words.push({ text, start: cursor, end: cursor + 0.35, join: false });
      cursor += 0.35;
      continue;
    }
    const text = raw.text != null ? String(raw.text) : raw.word != null ? String(raw.word) : '';
    if (!text) continue;
    if (NEWLINE_TOKEN.test(text)) {
      words.push({ text, start: cursor, end: cursor, join: true });
      continue;
    }
    const start = Number.isFinite(Number(raw.start)) ? Math.max(0, Number(raw.start)) : cursor;
    let end = Number.isFinite(Number(raw.end)) ? Math.max(start, Number(raw.end)) : null;
    if (end == null) end = start + 0.35;
    const clean = { ...raw, text, start, end, join: Boolean(raw.join) };
    words.push(clean);
    cursor = Math.max(cursor, end, start);
  }

  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    if (NEWLINE_TOKEN.test(word.text)) continue;
    if (word.end == null) {
      const next = words.slice(i + 1).find((w) => !NEWLINE_TOKEN.test(w.text) && w.start > word.start);
      word.end = next ? Math.min(next.start, word.start + 2) : word.start + 0.35;
    }
  }
  return words;
}

/** True when a token is a paragraph or line break marker rather than spoken text. */
export function isBreakToken(word) {
  return !word || NEWLINE_TOKEN.test(String(word.text ?? ''));
}

/**
 * Join words using TinyASR's `join` flag: `join: true` means the word attaches to
 * the previous one without a space (useful for Khmer, Thai and CJK output).
 */
export function joinWords(words) {
  const list = normalizeWords(words);
  let out = '';
  for (let i = 0; i < list.length; i += 1) {
    const word = list[i];
    if (NEWLINE_TOKEN.test(word.text)) {
      if (!out.endsWith('\n')) out += '\n';
      continue;
    }
    const compact = COMPACT_SCRIPT.test(word.text);
    const previous = out[out.length - 1] ?? '';
    const needsSpace =
      out.length > 0 &&
      previous !== '\n' &&
      !word.join &&
      !compact &&
      !/\s$/.test(out);
    out += (needsSpace ? ' ' : '') + word.text;
  }
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Group words into caption cues.
 * Breaks on paragraph tokens, sentence punctuation, clause punctuation in long cues,
 * and when a cue would exceed maxChars, maxWords or maxDuration.
 */
export function groupIntoCues(input, options = {}) {
  const {
    maxChars = 46,
    maxDuration = 6,
    maxWords = 14,
  } = options;
  const words = normalizeWords(input);
  const cues = [];
  let current = [];

  const flush = () => {
    if (!current.length) return;
    const start = current[0].start;
    const end = Math.max(current[current.length - 1].end ?? start, start);
    const text = joinWords(current);
    if (text) cues.push({ start, end, text, words: current.slice() });
    current = [];
  };

  for (const word of words) {
    if (isBreakToken(word)) {
      flush();
      continue;
    }
    if (!word.text.trim()) continue;

    const candidate = current.concat(word);
    const candidateText = joinWords(candidate);
    const duration = (word.end ?? word.start) - candidate[0].start;
    const tooLong =
      current.length > 0 &&
      (candidateText.length > maxChars ||
        candidate.length > maxWords ||
        duration > maxDuration);

    if (tooLong) flush();
    current.push(word);

    const text = joinWords(current);
    if (SENTENCE_END.test(word.text) && text.length >= 12) flush();
    else if (CLAUSE_END.test(word.text) && text.length >= 30) flush();
  }
  flush();

  for (let i = 0; i < cues.length; i += 1) {
    const cue = cues[i];
    let end = Math.max(cue.end, cue.start + 0.4);
    const next = cues[i + 1];
    if (next && next.start > cue.start && end > next.start) end = Math.max(cue.start + 0.05, next.start);
    // Keep word end values consistent with the display cue.
    cue.end = end;
  }
  return cues;
}

/** Normalize explicit cues (objects with start, end, text) and sort them. */
export function normalizeCues(cues) {
  if (!Array.isArray(cues)) return [];
  return cues
    .map((cue) => {
      const start = Math.max(0, Number(cue.start) || 0);
      const end = Math.max(start, Number(cue.end) || start);
      const text = String(cue.text ?? '').trim();
      return text ? { ...cue, start, end, text } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

/** Format seconds as HH:MM:SS.mmm (WebVTT) or HH:MM:SS,mmm (SRT). */
export function formatTimestamp(seconds, options = {}) {
  const { comma = false } = options;
  const totalMs = Math.max(0, Math.round((Number(seconds) || 0) * 1000));
  const hours = Math.floor(totalMs / 3600000);
  const minutes = Math.floor((totalMs % 3600000) / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  const pad = (value, size = 2) => String(value).padStart(size, '0');
  return `${pad(hours)}:${pad(minutes)}:${pad(secs)}${comma ? ',' : '.'}${pad(ms, 3)}`;
}

/** Format seconds for compact UI labels: 0:07 or 1:02:09. */
export function formatClock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  return `${minutes}:${String(secs).padStart(2, '0')}`;
}

/** Build SubRip (.srt) text from cues or word timestamps. */
export function toSRT(input, options = {}) {
  const cues = Array.isArray(input) && input.length && input[0].words
    ? normalizeCues(input)
    : input && Array.isArray(input.cues)
      ? normalizeCues(input.cues)
      : groupIntoCues(input, options);
  return cues
    .map((cue, index) => {
      const start = formatTimestamp(cue.start, { comma: true });
      const end = formatTimestamp(Math.max(cue.end, cue.start + 0.05), { comma: true });
      const text = cue.text.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n');
      return `${index + 1}\n${start} --> ${end}\n${text}\n`;
    })
    .join('\n');
}

/** Build WebVTT (.vtt) text from cues or word timestamps. */
export function toVTT(input, options = {}) {
  const cues = Array.isArray(input) && input.length && input[0].words
    ? normalizeCues(input)
    : input && Array.isArray(input.cues)
      ? normalizeCues(input.cues)
      : groupIntoCues(input, options);
  const body = cues
    .map((cue) => {
      const start = formatTimestamp(cue.start);
      const end = formatTimestamp(Math.max(cue.end, cue.start + 0.05));
      const text = cue.text.replace(/\r\n?/g, '\n').replace(/-->/g, '→').replace(/\n{3,}/g, '\n\n');
      return `${start} --> ${end}\n${text}\n`;
    })
    .join('\n');
  return `WEBVTT\n\n${body}`;
}

/**
 * Index of the word playing at `time`, or -1 when no word is active.
 * Uses binary search over word start times and allows a small tail tolerance.
 */
export function findActiveWord(input, time, options = {}) {
  const words = Array.isArray(input) ? input : normalizeWords(input);
  const { tolerance = 0.12 } = options;
  if (!words.length || !Number.isFinite(time)) return -1;
  let low = 0;
  let high = words.length - 1;
  let candidate = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const word = words[mid];
    if (isBreakToken(word)) {
      // Break tokens have no duration. Move past them in the direction of time.
      if (word.start <= time) candidate = mid;
      low = mid + 1;
      continue;
    }
    if (word.start <= time) {
      candidate = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  while (candidate >= 0 && isBreakToken(words[candidate])) candidate -= 1;
  if (candidate < 0) return -1;
  const word = words[candidate];
  const end = word.end == null ? Infinity : word.end;
  if (time <= end + tolerance) return candidate;
  return -1;
}

/** Build a Markdown document from a session: front matter fields, notes and timestamped transcript. */
export function toMarkdown(session = {}) {
  const {
    title = 'Untitled recording',
    date = '',
    duration = 0,
    notes = '',
    cues = [],
    words = [],
  } = session;
  const lines = [`# ${String(title).trim() || 'Untitled recording'}`];
  const meta = [];
  if (date) meta.push(`**Date:** ${date}`);
  if (duration > 0) meta.push(`**Duration:** ${formatClock(duration)}`);
  if (meta.length) lines.push('', meta.join(' · '));
  lines.push('', '## Notes', '', String(notes || '').trim() || '_No notes yet._');

  const resolved = cues.length ? normalizeCues(cues) : groupIntoCues(words);
  lines.push('', '## Transcript', '');
  if (!resolved.length) {
    lines.push('_No transcript yet._');
  } else {
    for (const cue of resolved) {
      lines.push(`**[${formatClock(cue.start)}]** ${cue.text}`, '');
    }
  }
  return `${lines.join('\n').replace(/\n{4,}/g, '\n\n\n').trim()}\n`;
}

/** Safe filename stem from a title. */
export function slugify(text, fallback = 'recording') {
  const slug = String(text || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || fallback;
}
