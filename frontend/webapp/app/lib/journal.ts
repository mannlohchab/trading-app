// Trade journal notes, one per trade (keyed by the order that opened it), kept in this browser. The
// trades themselves come from the paper account; this store only holds what the user wrote about them.
import { useSyncExternalStore } from "react";

const KEY = "terminal.journalNotes";
const MAX = 500;

type Notes = Record<string, string>;

const listeners = new Set<() => void>();
let cache: Notes | null = null;

function read(): Notes {
  if (cache) return cache;
  let notes: Notes = {};
  try {
    const parsed = JSON.parse(window.localStorage.getItem(KEY) ?? "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [id, text] of Object.entries(parsed)) {
        if (typeof text === "string" && text) notes[id] = text;
      }
    }
  } catch {
    // Unreadable storage: start empty.
  }
  cache = notes;
  return notes;
}

function write(notes: Notes) {
  cache = notes;
  try {
    const ids = Object.keys(notes);
    // The oldest spill over the cap; ids embed no time, so "oldest" is just insertion order.
    const kept = ids.length > MAX ? Object.fromEntries(ids.slice(ids.length - MAX).map((id) => [id, notes[id]])) : notes;
    window.localStorage.setItem(KEY, JSON.stringify(kept));
  } catch {
    // Full or blocked storage: the in-memory notes still work for this session.
  }
  listeners.forEach((l) => l());
}

/** Saves a trade's note under its first key and clears the others, whose text it now includes. */
export function setJournalNote([key, ...merged]: string[], text: string) {
  const notes = { ...read() };
  for (const id of merged) delete notes[id];
  if (text.trim()) notes[key!] = text;
  else delete notes[key!];
  write(notes);
}

const EMPTY: Notes = {};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useJournalNotes(): Notes {
  return useSyncExternalStore(subscribe, read, () => EMPTY);
}
