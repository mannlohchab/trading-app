// Undo / redo for chart drawings. The drawing layer reports every change, including each step of
// a drag and each typed character, so changes are grouped: a burst of changes with no pause longer
// than `idleMs` is one undo step.
import type { Drawing } from "./drawings";

const clone = (list: Drawing[]): Drawing[] => list.map((d) => ({ ...d, points: d.points.map((p) => ({ ...p })) }));

export class DrawingHistory {
  private undoStack: Drawing[][] = [];
  private redoStack: Drawing[][] = [];
  /** The state at the end of the last finished burst. */
  private committed: Drawing[];
  private burstOpen = false;
  private lastChange = 0;

  constructor(
    initial: Drawing[] = [],
    private readonly idleMs = 400,
    private readonly limit = 100,
  ) {
    this.committed = clone(initial);
  }

  /** Starts over (new pair loaded). */
  reset(drawings: Drawing[]) {
    this.undoStack = [];
    this.redoStack = [];
    this.committed = clone(drawings);
    this.burstOpen = false;
  }

  /** Call on every change with the new list. */
  record(drawings: Drawing[], now = Date.now()) {
    if (!this.burstOpen || now - this.lastChange > this.idleMs) {
      if (this.burstOpen) this.burstOpen = false;
      this.undoStack.push(this.committed);
      if (this.undoStack.length > this.limit) this.undoStack.shift();
      this.redoStack = [];
      this.burstOpen = true;
    }
    this.lastChange = now;
    this.committed = clone(drawings);
  }

  /** Closes the current burst, so the next change starts a new undo step. */
  settle() {
    this.burstOpen = false;
  }

  canUndo() {
    return this.undoStack.length > 0;
  }

  canRedo() {
    return this.redoStack.length > 0;
  }

  /** The list to show after undoing, or null when there is nothing to undo. */
  undo(): Drawing[] | null {
    const previous = this.undoStack.pop();
    if (!previous) return null;
    this.redoStack.push(this.committed);
    this.committed = previous;
    this.burstOpen = false;
    return clone(previous);
  }

  redo(): Drawing[] | null {
    const next = this.redoStack.pop();
    if (!next) return null;
    this.undoStack.push(this.committed);
    this.committed = next;
    this.burstOpen = false;
    return clone(next);
  }
}
