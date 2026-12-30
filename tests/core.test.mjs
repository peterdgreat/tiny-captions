import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findActiveWord,
  formatClock,
  formatTimestamp,
  groupIntoCues,
  joinWords,
  normalizeCues,
  normalizeWords,
  slugify,
  toMarkdown,
  toSRT,
  toVTT,
} from '../src/core.js';

const words = [
  { text: 'Hello', start: 0.0, end: 0.45 },
  { text: 'world.', start: 0.5, end: 1.0 },
  { text: 'This', start: 1.2, end: 1.4 },
  { text: 'is', start: 1.45, end: 1.6 },
  { text: 'tiny', start: 1.65, end: 1.9 },
  { text: 'captions.', start: 1.95, end: 2.5 },
];

test('normalizeWords fills missing timings and keeps order', () => {
  const out = normalizeWords([{ text: 'one' }, { word: 'two', start: 2 }, { text: 'three', start: 3, end: 3.5 }]);
  assert.equal(out.length, 3);
  assert.equal(out[0].text, 'one');
  assert.equal(out[0].start, 0);
  assert.equal(out[0].end, 0.35);
  assert.equal(out[1].text, 'two');
  assert.equal(out[1].end, 2.35);
  assert.equal(out[2].end, 3.5);
});

test('normalizeWords accepts JSON strings and word lists wrapped in an object', () => {
  assert.equal(normalizeWords('[{"text":"hi","start":0,"end":1}]').length, 1);
  assert.equal(normalizeWords({ words }).length, words.length);
  assert.deepEqual(normalizeWords(null), []);
  assert.deepEqual(normalizeWords('not json'), []);
});

test('joinWords respects the join flag and paragraph tokens', () => {
  const joined = joinWords([
    { text: 'Hello', start: 0, end: 1 },
    { text: 'world', start: 1, end: 2 },
    { text: '\n', start: 2, end: 2 },
    { text: 'Next', start: 2, end: 3 },
  ]);
  assert.equal(joined, 'Hello world\nNext');

  const joinedWithoutSpace = joinWords([
    { text: 'សួស្តី', start: 0, end: 1 },
    { text: 'ពិភពលោក', start: 1, end: 2, join: true },
  ]);
  assert.equal(joinedWithoutSpace, 'សួស្តីពិភពលោក');
});

test('groupIntoCues breaks on sentence ends and respects limits', () => {
  const cues = groupIntoCues(words, { maxChars: 24, maxDuration: 4, maxWords: 6 });
  assert.equal(cues.length, 2);
  assert.equal(cues[0].text, 'Hello world.');
  assert.equal(cues[1].text, 'This is tiny captions.');
  assert.ok(Math.abs(cues[1].end - 2.5) < 1e-9);
});

test('groupIntoCues limits long sentences by characters and duration', () => {
  const long = Array.from({ length: 30 }, (_, i) => ({
    text: `word${i}`,
    start: i * 0.5,
    end: i * 0.5 + 0.4,
  }));
  const cues = groupIntoCues(long, { maxChars: 24, maxDuration: 2.4, maxWords: 8 });
  assert.ok(cues.length > 1);
  for (const cue of cues) {
    assert.ok(cue.text.length <= 30, `cue too long: ${cue.text}`);
    assert.ok(cue.end >= cue.start);
  }
});

test('formatTimestamp and formatClock', () => {
  assert.equal(formatTimestamp(0), '00:00:00.000');
  assert.equal(formatTimestamp(3723.456, { comma: true }), '01:02:03,456');
  assert.equal(formatClock(7.9), '0:07');
  assert.equal(formatClock(62), '1:02');
  assert.equal(formatClock(3725), '1:02:05');
});

test('toSRT and toVTT output valid blocks', () => {
  const cues = groupIntoCues(words);
  const srt = toSRT(cues);
  assert.match(srt, /^1\n00:00:00,000 --> 00:00:01,000\nHello world\.\n/);
  assert.ok(srt.includes('\n2\n00:00:01,200 --> 00:00:02,500\nThis is tiny captions.\n'));

  const vtt = toVTT(cues);
  assert.ok(vtt.startsWith('WEBVTT\n\n'));
  assert.ok(vtt.includes('00:00:00.000 --> 00:00:01.000\nHello world.'));
});

test('toSRT and toVTT also accept raw words and explicit cue objects', () => {
  const fromWords = toSRT(words);
  assert.match(fromWords, /Hello world\./);
  const explicit = normalizeCues([{ start: 2, end: 1, text: '  Later  ' }, { start: 0, end: 0, text: '' }]);
  assert.equal(explicit.length, 1);
  assert.equal(explicit[0].start, 2);
  assert.equal(explicit[0].end, 2);
  assert.ok(toVTT({ cues: explicit }).includes('00:00:02.000 --> 00:00:02.050'));
});

test('findActiveWord tracks start and end times', () => {
  assert.equal(findActiveWord(words, -1), -1);
  assert.equal(findActiveWord(words, 0.2), 0);
  assert.equal(findActiveWord(words, 0.7), 1);
  assert.equal(findActiveWord(words, 1.1), 1, 'small gap tolerance keeps the previous word');
  assert.equal(findActiveWord(words, 1.3), 2);
  assert.equal(findActiveWord(words, 4), -1);
});

test('toMarkdown builds notes and timestamped transcript', () => {
  const md = toMarkdown({
    title: 'Weekly sync',
    date: '2026-12-29',
    duration: 65,
    notes: 'Ship the captions component.',
    words,
  });
  assert.ok(md.startsWith('# Weekly sync\n\n**Date:** 2026-12-29 · **Duration:** 1:05\n'));
  assert.ok(md.includes('## Notes\n\nShip the captions component.'));
  assert.ok(md.includes('**[0:00]** Hello world.'));
  assert.ok(md.includes('**[0:01]** This is tiny captions.'));
});

test('slugify produces safe filenames', () => {
  assert.equal(slugify('Weekly Sync: Q1 / Q2'), 'weekly-sync-q1-q2');
  assert.equal(slugify('!!!', 'recording'), 'recording');
});
