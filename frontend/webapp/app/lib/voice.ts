// Voice chat with TradingGurukul AI. The browser's speech recognition turns what the user says into a
// message; the reply is read aloud (the server's voice when it has one, otherwise the browser's).
// In voice chat the two are chained: listen, send, speak the reply, listen again, until the user
// ends it. One microphone for the whole app, so the state lives here rather than in a component.
import { useSyncExternalStore } from "react";

export type VoicePhase = "off" | "listening" | "thinking" | "speaking";

export type VoiceState = {
  /** Where the voice chat is in its loop; "off" when it isn't running. */
  phase: VoicePhase;
  /** What has been heard so far in this turn. */
  transcript: string;
  /** Why voice stopped or what to do about it, in plain words. */
  note: string | null;
  /** Read every reply aloud, typed messages and tracking updates included. */
  speakReplies: boolean;
};

const SPEAK_KEY = "rivume.voice.speakReplies";
/** The server reads at most this much per reply (ai.routes SPEECH_MAX_CHARS). */
export const SPEECH_MAX_CHARS = 1500;
/** Voice chat ends after this many turns in a row with nothing heard. */
const MAX_SILENT_TURNS = 2;

// ---- Text to read ---------------------------------------------------------------------------------

/**
 * A reply as text to read aloud: markdown marks, tables, code, links and emoji removed, then cut at
 * a sentence end inside the server's limit.
 */
export function speakable(markdown: string, max = SPEECH_MAX_CHARS): string {
  const text = markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^\s*\|.*\|\s*$/gm, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s{0,3}>\s?/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*(\d+)[.)]\s+/gm, "")
    .replace(/(\*\*|__|\*|_|~~)(?=\S)([\s\S]*?\S)\1/g, "$2")
    .replace(/[*_~#]+/g, " ")
    .replace(/\p{Extended_Pictographic}/gu, "")
    .replace(/\s*\n+\s*/g, ". ")
    .replace(/([.!?:;,])\s*\.(?=\s|$)/g, "$1")
    .replace(/\s+/g, " ")
    .replace(/^[\s.]+/, "")
    .trim();
  // Nothing but punctuation left (a reply that was only a table or code): nothing to read.
  if (!/[\p{L}\p{N}]/u.test(text)) return "";
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const end = Math.max(head.lastIndexOf(". "), head.lastIndexOf("? "), head.lastIndexOf("! "));
  return (end > max * 0.5 ? head.slice(0, end + 1) : head.slice(0, head.lastIndexOf(" "))).trim();
}

/** About this many characters are read per request: one or two sentences. */
const CHUNK_CHARS = 220;

/**
 * A reply cut into pieces to read one after another, so the voice starts after the first sentence
 * is ready instead of after the whole reply. The first piece is a single sentence; later ones are
 * sentences joined up to about `size` characters; a sentence longer than that is cut at a comma or
 * a space.
 */
export function speechChunks(text: string, size = CHUNK_CHARS): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  // A sentence ends at ". ", "? " or "! " (so the dot in 1.0735 does not end one).
  const sentences: string[] = [];
  const end = /[.!?]+(?=\s|$)/g;
  let from = 0;
  for (let match = end.exec(clean); match; match = end.exec(clean)) {
    sentences.push(clean.slice(from, match.index + match[0].length).trim());
    from = match.index + match[0].length;
  }
  if (from < clean.length) sentences.push(clean.slice(from).trim());
  const pieces: string[] = [];
  for (const sentence of sentences) {
    if (!/[\p{L}\p{N}]/u.test(sentence)) continue;
    let rest = sentence;
    while (rest.length > size * 1.6) {
      const head = rest.slice(0, size);
      const cut = Math.max(head.lastIndexOf(", "), head.lastIndexOf("; "), head.lastIndexOf(": "));
      const at = cut > size * 0.4 ? cut + 1 : head.lastIndexOf(" ") > 0 ? head.lastIndexOf(" ") : size;
      pieces.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    if (rest) pieces.push(rest);
  }
  const chunks: string[] = [];
  for (const piece of pieces) {
    const last = chunks.length - 1;
    // Never add to the first chunk: it is what the listener waits for.
    if (last >= 1 && chunks[last]!.length + 1 + piece.length <= size) chunks[last] = `${chunks[last]} ${piece}`;
    else chunks.push(piece);
  }
  return chunks;
}

// ---- Speech recognition ---------------------------------------------------------------------------

type RecognitionResult = { isFinal: boolean; 0: { transcript: string } };
type RecognitionEvent = { resultIndex: number; results: ArrayLike<RecognitionResult> };
type Recognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};

function recognitionCtor(): (new () => Recognition) | null {
  if (typeof window === "undefined") return null;
  const host = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return host.SpeechRecognition ?? host.webkitSpeechRecognition ?? null;
}

/** Whether this browser can turn speech into text (Chrome, Edge, Safari). */
export const speechRecognitionSupported = () => recognitionCtor() !== null;

const NO_RECOGNITION = "This browser has no speech recognition. Use Chrome, Edge or Safari, or type your message.";

function recognitionProblem(code: string | undefined): string | null {
  switch (code) {
    case "aborted":
    case "no-speech":
      return null;
    case "not-allowed":
    case "service-not-allowed":
      return "Microphone permission is off. Allow it for this site, or type your message.";
    case "audio-capture":
      return "No microphone was found. Plug one in, or type your message.";
    case "network":
      return "Speech recognition needs an internet connection. Type your message instead.";
    default:
      return "Speech recognition stopped. Try again, or type your message.";
  }
}

// ---- The store ------------------------------------------------------------------------------------

function savedSpeakReplies(): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem(SPEAK_KEY) === "1";
  } catch {
    return false;
  }
}

let state: VoiceState = { phase: "off", transcript: "", note: null, speakReplies: false };
let loaded = false;
const listeners = new Set<() => void>();
const SERVER_STATE: VoiceState = { phase: "off", transcript: "", note: null, speakReplies: false };

function snapshot(): VoiceState {
  if (!loaded) {
    loaded = true;
    state = { ...state, speakReplies: savedSpeakReplies() };
  }
  return state;
}

function patch(next: Partial<VoiceState>) {
  state = { ...snapshot(), ...next };
  listeners.forEach((l) => l());
}

export function useVoice(): VoiceState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    snapshot,
    () => SERVER_STATE,
  );
}

/** Sends what was heard to the chat on screen; false when it could not be sent (a reply is still streaming). */
type VoiceSend = (text: string) => Promise<boolean>;
let sendHeard: VoiceSend | null = null;

/** The chat registers how a spoken message is sent (app layout, once). */
export function bindVoiceSend(send: VoiceSend) {
  sendHeard = send;
  return () => {
    if (sendHeard === send) sendHeard = null;
  };
}

let recognition: Recognition | null = null;
/** Bumped whenever the loop is restarted or ended, so callbacks from an earlier turn do nothing. */
let turn = 0;
let silentTurns = 0;

function stopRecognition() {
  const r = recognition;
  recognition = null;
  if (!r) return;
  r.onresult = null;
  r.onerror = null;
  r.onend = null;
  try {
    r.abort();
  } catch {
    // Already stopped.
  }
}

function listen() {
  const Ctor = recognitionCtor();
  if (!Ctor) {
    endVoiceChat(NO_RECOGNITION);
    return;
  }
  stopRecognition();
  stopSpeaking();
  const mine = ++turn;
  const r = new Ctor();
  r.lang = typeof navigator !== "undefined" && navigator.language ? navigator.language : "en-US";
  r.interimResults = true;
  // One utterance per turn: recognition ends by itself when the user stops talking.
  r.continuous = false;
  let heard = "";
  let problem: string | null = null;
  r.onresult = (event) => {
    if (mine !== turn) return;
    let text = "";
    for (let i = 0; i < event.results.length; i++) text += event.results[i]?.[0]?.transcript ?? "";
    heard = text.trim();
    patch({ transcript: heard });
  };
  r.onerror = (event) => {
    if (mine === turn) problem = recognitionProblem(event.error);
  };
  r.onend = () => {
    if (mine !== turn) return;
    recognition = null;
    if (problem) {
      endVoiceChat(problem);
      return;
    }
    if (!heard) {
      if (++silentTurns >= MAX_SILENT_TURNS) endVoiceChat("I didn't hear anything, so voice chat is paused. Tap the microphone to talk again.");
      else listen();
      return;
    }
    silentTurns = 0;
    patch({ phase: "thinking", transcript: heard });
    const send = sendHeard;
    if (!send) {
      endVoiceChat("The chat isn't ready yet. Try again in a moment.");
      return;
    }
    // The reply comes back through replyFinished; a message that could not be sent is listened for again.
    void send(heard).then((sent) => {
      if (!sent && mine === turn && state.phase === "thinking") listen();
    });
  };
  recognition = r;
  // The "no voice here" note stays up while listening goes on: the replies will be text only.
  patch({ phase: "listening", transcript: "", note: noVoice ? NO_VOICE_NOTE : null });
  try {
    r.start();
  } catch {
    recognition = null;
    endVoiceChat("The microphone did not start. Allow it for this site, or type your message.");
  }
}

/** Starts the voice chat loop: listen, send, speak the reply, listen again. */
export function startVoiceChat() {
  silentTurns = 0;
  listen();
}

/** Ends voice chat; `note` says why when it wasn't the user. */
export function endVoiceChat(note: string | null = null) {
  turn++;
  stopRecognition();
  stopSpeaking();
  patch({ phase: "off", transcript: "", note });
}

/** While the reply is being read: stop reading and listen to the user instead. */
export function interruptSpeaking() {
  if (state.phase !== "speaking") return;
  silentTurns = 0;
  listen();
}

/** In voice chat while still listening: send what has been heard so far now. */
export function finishListening() {
  try {
    recognition?.stop();
  } catch {
    // Already stopped.
  }
}

export function setSpeakReplies(on: boolean) {
  try {
    window.localStorage.setItem(SPEAK_KEY, on ? "1" : "0");
  } catch {
    // Blocked storage: the choice lasts for this visit.
  }
  if (!on && state.phase === "off") stopSpeaking();
  patch({ speakReplies: on });
}

export function dismissVoiceNote() {
  if (state.note) patch({ note: null });
}

/** Whether the reply to a message sent now will be read aloud. */
export function wantsSpokenReply(): boolean {
  const s = snapshot();
  return s.phase !== "off" || s.speakReplies;
}

/** A message whose reply will be spoken is on its way: stop listening and reading. */
export function spokenTurnStarted() {
  stopSpeaking();
  if (state.phase === "off") return;
  turn++;
  stopRecognition();
  patch({ phase: "thinking" });
}

/**
 * The reply to a spoken turn is complete: read it, then (in voice chat) listen again. `text` is
 * null when the reply failed (`problem` says why) or the user stopped it.
 */
export async function replyFinished(text: string | null, problem?: string) {
  const inChat = state.phase !== "off";
  const mine = ++turn;
  const words = text ? speakable(text) : "";
  if (!words) {
    if (!inChat) return;
    if (problem) endVoiceChat(`Voice chat paused. ${problem}`);
    else listen();
    return;
  }
  if (inChat) patch({ phase: "speaking", transcript: "" });
  await speak(words);
  if (mine !== turn) return;
  if (state.phase === "speaking") listen();
}

// ---- Reading aloud --------------------------------------------------------------------------------

let audio: HTMLAudioElement | null = null;
let audioUrl: string | null = null;
let speechAbort: AbortController | null = null;
/** Whether the server has a voice; asked once per visit (null = not asked yet). */
let serverVoice: boolean | null = null;
let finishSpeaking: (() => void) | null = null;

export function stopSpeaking() {
  speechAbort?.abort();
  speechAbort = null;
  if (audio) {
    audio.onended = null;
    audio.onerror = null;
    audio.pause();
    audio = null;
  }
  if (audioUrl) {
    URL.revokeObjectURL(audioUrl);
    audioUrl = null;
  }
  if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
  const done = finishSpeaking;
  finishSpeaking = null;
  done?.();
}

async function serverSpeech(text: string, signal: AbortSignal): Promise<Blob | null> {
  try {
    if (serverVoice === null) {
      const status = await fetch("/api/v1/ai/speech", { signal, credentials: "include", headers: { Accept: "application/json" } });
      if (status.ok) serverVoice = ((await status.json()) as { available?: unknown }).available === true;
    }
    if (!serverVoice) return null;
    const res = await fetch("/api/v1/ai/speech", {
      method: "POST",
      signal,
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    if (res.status === 503) serverVoice = false;
    if (!res.ok) return null;
    const blob = await res.blob();
    return blob.size > 0 ? blob : null;
  } catch {
    return null;
  }
}

/** Shown when nothing can read a reply aloud, instead of staying silent without a word. */
export const NO_VOICE_NOTE = "Replies can't be read aloud here: this browser has no voice installed and the server voice is off. They still appear as text.";
/** Set once the browser turned out to have no voice, so the note stays up while that is true. */
let noVoice = false;

/** Whether the browser has a voice of its own. Voices load late in some browsers, so this waits a moment for them. */
async function browserHasVoice(): Promise<boolean> {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return false;
  const synth = window.speechSynthesis;
  if (synth.getVoices().length) return true;
  await new Promise<void>((resolve) => {
    const timer = window.setTimeout(resolve, 1200);
    synth.addEventListener?.("voiceschanged", () => { window.clearTimeout(timer); resolve(); }, { once: true });
  });
  return synth.getVoices().length > 0;
}

async function browserSpeech(text: string): Promise<void> {
  if (!(await browserHasVoice())) {
    // Linux browsers usually ship without one; speaking would silently do nothing (or never end).
    noVoice = true;
    patch({ note: NO_VOICE_NOTE });
    return;
  }
  return new Promise((resolve) => {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = navigator.language || "en-US";
    utterance.rate = 1.03;
    finishSpeaking = resolve;
    // A browser that never reports the end must not leave voice chat stuck on "speaking".
    const giveUp = window.setTimeout(() => done(), Math.max(8000, text.length * 130));
    const done = () => {
      window.clearTimeout(giveUp);
      if (finishSpeaking === resolve) finishSpeaking = null;
      resolve();
    };
    utterance.onend = done;
    utterance.onerror = done;
    window.speechSynthesis.speak(utterance);
  });
}

/** Plays one clip; resolves false when the browser could not play it. */
function playClip(blob: Blob): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const url = URL.createObjectURL(blob);
    const el = new Audio(url);
    audio = el;
    audioUrl = url;
    finishSpeaking = () => resolve(true);
    const settle = (ok: boolean) => {
      finishSpeaking = null;
      if (audio === el) audio = null;
      if (audioUrl === url) audioUrl = null;
      URL.revokeObjectURL(url);
      resolve(ok);
    };
    el.onended = () => settle(true);
    el.onerror = () => settle(false);
    el.play().catch(() => settle(false));
  });
}

/**
 * Reads `text` aloud; resolves when it has finished or was stopped. The server's voice reads it a
 * sentence or two at a time (the next piece is fetched while one plays); whatever the server
 * cannot read, or the browser cannot play, is read by the browser's own voice.
 */
export async function speak(text: string): Promise<void> {
  stopSpeaking();
  const words = text.trim();
  if (!words || typeof window === "undefined") return;
  const abort = new AbortController();
  speechAbort = abort;
  const parts = speechChunks(words);
  let next: Promise<Blob | null> = serverSpeech(parts[0] ?? words, abort.signal);
  for (let i = 0; i < parts.length; i++) {
    const blob = await next;
    if (abort.signal.aborted) return;
    if (!blob) return browserSpeech(parts.slice(i).join(" "));
    if (noVoice) {
      noVoice = false;
      if (state.note === NO_VOICE_NOTE) patch({ note: null });
    }
    next = i + 1 < parts.length ? serverSpeech(parts[i + 1]!, abort.signal) : Promise.resolve(null);
    const played = await playClip(blob);
    if (abort.signal.aborted) return;
    // The clip would not play (unsupported format, blocked autoplay): the browser's voice instead.
    if (!played) return browserSpeech(parts.slice(i).join(" "));
  }
}
