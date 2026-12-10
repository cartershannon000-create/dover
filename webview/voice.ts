import { useEffect, useRef, useState } from 'react';
import { useAppearance } from './appearance';
import { speakable } from './speakable';

// Voice (D32): the Chief of Staff's replies read aloud with the system's own voices
// (speechSynthesis), and dictation through the operating system. Webviews can't record audio, so
// talking goes through macOS Dictation (Fn twice) or Windows voice typing (Win+H) into the box.

export const canSpeak = () => typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined';

/**
 * Reads `answer` aloud each time a turn ends (live goes true → false) while voice mode is on.
 * Returns whether it is speaking and a way to stop.
 */
export function useSpeakReplies(answer: string | undefined, live: boolean): { on: boolean; speaking: boolean; stop: () => void } {
  const { speak, voice } = useAppearance();
  const [speaking, setSpeaking] = useState(false);
  const wasLive = useRef(live);
  useEffect(() => {
    const ended = wasLive.current && !live;
    wasLive.current = live;
    if (!ended || !speak || !answer || !canSpeak()) return;
    const text = speakable(answer);
    if (!text) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const v = voice && speechSynthesis.getVoices().find((x) => x.name === voice);
    if (v) u.voice = v;
    u.onend = u.onerror = () => setSpeaking(false);
    setSpeaking(true);
    speechSynthesis.speak(u);
  }, [live, answer, speak, voice]);
  // Starting a new turn, or turning voice off, stops the old reply.
  useEffect(() => {
    if ((live || !speak) && canSpeak()) {
      speechSynthesis.cancel();
      setSpeaking(false);
    }
  }, [live, speak]);
  useEffect(() => () => void (canSpeak() && speechSynthesis.cancel()), []);
  return {
    on: speak,
    speaking,
    stop: () => {
      if (canSpeak()) speechSynthesis.cancel();
      setSpeaking(false);
    },
  };
}

/** How to dictate on this computer. */
export function dictationHint(): string {
  const mac = /Mac/i.test(navigator.platform || navigator.userAgent);
  return mac ? 'Press Fn twice to talk, or type…' : 'Press Win+H to talk, or type…';
}
