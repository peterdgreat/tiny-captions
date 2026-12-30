/**
 * React wrapper for <captioned-audio>.
 * Works with React 18 and 19 without a JSX build step.
 *
 * Usage:
 *   import { CaptionedAudioPlayer } from 'tiny-captions/react';
 *   <CaptionedAudioPlayer src="/meeting.m4a" words={words} label="Weekly sync" />
 */
import { createElement, useEffect, useRef } from 'react';
import './captioned-audio.js';

export function CaptionedAudioPlayer({
  src,
  words,
  cues,
  label = 'Audio recording',
  filename,
  hideExport = false,
  follow = true,
  className,
  style,
  onWordChange,
  onReady,
}) {
  const ref = useRef(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    const handleWord = (event) => onWordChange && onWordChange(event.detail, event);
    const handleReady = (event) => onReady && onReady(event.detail, event);
    element.addEventListener('wordchange', handleWord);
    element.addEventListener('captionsready', handleReady);
    return () => {
      element.removeEventListener('wordchange', handleWord);
      element.removeEventListener('captionsready', handleReady);
    };
  }, [onWordChange, onReady]);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (cues && cues.length) element.setCues(cues);
    else if (words) element.setWords(words);
    else {
      element.setCues([]);
    }
  }, [words, cues]);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (src) element.setAttribute('src', src);
    else element.removeAttribute('src');
  }, [src]);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (filename) element.setAttribute('filename', filename);
    else element.removeAttribute('filename');
  }, [filename]);

  return createElement('captioned-audio', {
    ref,
    class: className,
    style,
    label,
    ...(hideExport ? { 'hide-export': '' } : {}),
    ...(follow ? {} : { follow: 'false' }),
  });
}

export default CaptionedAudioPlayer;
