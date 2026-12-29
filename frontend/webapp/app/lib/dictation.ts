// Voice typing: records the microphone, converts to the WAV the server takes, and returns the words.
import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch, humanizeApiError } from "./api/client";

/** The server's limit for one recording. */
export const MAX_SECONDS = 60;
const RATE = 16_000;

/** Mono samples (-1..1) as a 16-bit PCM WAV file. */
export function encodeWav(samples: Float32Array, rate = RATE): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const word = (at: number, s: string) => [...s].forEach((ch, i) => view.setUint8(at + i, ch.charCodeAt(0)));
  word(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  word(8, "WAVE");
  word(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  word(36, "data");
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 0x7fff, true));
  return bytes;
}

function base64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Whatever the browser recorded (WebM, MP4, Ogg) as 16 kHz mono WAV in base64. */
async function toWavBase64(recording: Blob): Promise<string> {
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(await recording.arrayBuffer());
    const length = Math.max(1, Math.floor(Math.min(decoded.duration, MAX_SECONDS) * RATE));
    const offline = new OfflineAudioContext(1, length, RATE);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start();
    return base64(encodeWav((await offline.startRendering()).getChannelData(0)));
  } finally {
    void context.close();
  }
}

/** Asked once per visit: whether this server can transcribe. */
let available: Promise<boolean> | null = null;
function serverCanTranscribe(): Promise<boolean> {
  available ??= apiFetch<{ available?: boolean }>("/api/v1/ai/transcribe").then(
    (r) => r.available === true,
    () => {
      available = null; // A failed check is tried again next time.
      return false;
    },
  );
  return available;
}

export type DictationPhase = "idle" | "starting" | "recording" | "transcribing";

/**
 * One microphone button: `toggle` starts recording, and again stops it and transcribes. The words
 * go to `onText`; problems go to `onError` in plain words. The microphone is released on unmount.
 */
export function useDictation(onText: (text: string) => void, onError: (message: string) => void) {
  const [supported, setSupported] = useState(false);
  const [phase, setPhase] = useState<DictationPhase>("idle");
  const [seconds, setSeconds] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const alive = useRef(true);
  const busy = useRef(false);
  const handlers = useRef({ onText, onError });
  handlers.current = { onText, onError };

  useEffect(() => {
    alive.current = true;
    if (navigator.mediaDevices && typeof MediaRecorder !== "undefined") {
      void serverCanTranscribe().then((yes) => alive.current && setSupported(yes));
    }
    return () => {
      alive.current = false;
      if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop();
    };
  }, []);

  useEffect(() => {
    if (phase !== "recording") return;
    const started = Date.now();
    const timer = window.setInterval(() => {
      const s = Math.floor((Date.now() - started) / 1000);
      setSeconds(s);
      if (s >= MAX_SECONDS && recorder.current?.state === "recording") recorder.current.stop();
    }, 250);
    return () => window.clearInterval(timer);
  }, [phase]);

  const toggle = useCallback(async () => {
    if (recorder.current?.state === "recording") return recorder.current.stop();
    if (busy.current) return;
    busy.current = true;
    setPhase("starting");
    let stream: MediaStream | null = null;
    const release = () => stream?.getTracks().forEach((t) => t.stop());
    const reset = () => {
      recorder.current = null;
      busy.current = false;
      if (alive.current) setPhase("idle");
    };
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!alive.current) return release();
      const chunks: Blob[] = [];
      const rec = new MediaRecorder(stream);
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      rec.onstop = async () => {
        release();
        if (!alive.current) return;
        setPhase("transcribing");
        try {
          const audio = await toWavBase64(new Blob(chunks, { type: rec.mimeType }));
          const { text } = await apiFetch<{ text: string }>("/api/v1/ai/transcribe", { method: "POST", body: { audio } });
          if (!alive.current) return;
          if (text) handlers.current.onText(text);
          else handlers.current.onError("I didn't catch any words. Try again, closer to the microphone.");
        } catch (err) {
          if (alive.current) handlers.current.onError(humanizeApiError(err));
        } finally {
          reset();
        }
      };
      rec.start();
      recorder.current = rec;
      setSeconds(0);
      setPhase("recording");
    } catch (err) {
      release();
      reset();
      const blocked = err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "SecurityError");
      handlers.current.onError(
        blocked ? "Allow microphone access for this site in your browser, then try again." : "No microphone could be started.",
      );
    }
  }, []);

  return { supported, phase, seconds, toggle };
}
