// The replay's transport, floated over the bottom of the chart: back one candle, play / pause,
// forward one candle, the speed, and the moment the replay has reached (click it to jump ahead).
import { useEffect, useRef, useState, type FormEvent } from "react";
import { isDailyOrLonger } from "../chart/period";
import { moment, toLocalInput } from "../../lib/replay/format";
import { REPLAY_SPEEDS, type ReplaySessionStore, type ReplaySnapshot } from "../../lib/replay/session-store";
import { Button } from "../ui/Button";
import { useDismiss } from "../ui/dismiss";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu";
import { Modal } from "../ui/Modal";
import { Separator } from "../ui/Separator";

export function ReplayTransport({ store, snapshot }: { store: ReplaySessionStore; snapshot: ReplaySnapshot }) {
  const [speedOpen, setSpeedOpen] = useState(false);
  const [jumpOpen, setJumpOpen] = useState(false);
  const speedRef = useRef<HTMLDivElement>(null);
  useDismiss(speedOpen, () => setSpeedOpen(false), [speedRef]);
  const { playing, atEnd, busy } = snapshot;

  return (
    <>
      <div
        role="toolbar"
        aria-label="Replay controls"
        className="lg lg--strong lg-blur lg-rim pop-in absolute bottom-10 left-1/2 z-(--z-raised) flex -translate-x-1/2 items-center gap-1 rounded-full px-2 py-1.5"
        style={{ "--origin": "bottom center", "--pop-y": "6px" } as React.CSSProperties}
      >
        <IconButton label={snapshot.canStepBack ? "Back one candle" : snapshot.stepBackHint || "Back one candle"} shortcut="←" tooltip="top" disabled={!snapshot.canStepBack} onClick={() => store.stepBack()}>
          <Icon size={15} strokeWidth={1.8}>
            <path d="M19 5l-9 7 9 7V5zM5 5v14" />
          </Icon>
        </IconButton>
        <button
          type="button"
          aria-label={playing ? "Pause" : atEnd ? "The replay has reached the present" : "Play"}
          title={playing ? "Pause (Space)" : atEnd ? "The replay has reached the present" : "Play (Space)"}
          disabled={(atEnd && !playing) || busy}
          onClick={() => store.toggle()}
          className="press sheen grid size-9 place-items-center rounded-full bg-ex-accent text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22)] hover:bg-ex-accent-hover disabled:pointer-events-none disabled:opacity-40"
        >
          <Icon size={16} strokeWidth={2}>
            {playing ? <path d="M9 5v14M15 5v14" /> : <path d="M8 5l11 7-11 7V5z" fill="currentColor" />}
          </Icon>
        </button>
        <IconButton label="Forward one candle" shortcut="→" tooltip="top" disabled={atEnd || busy} onClick={() => store.step()}>
          <Icon size={15} strokeWidth={1.8}>
            <path d="M5 5l9 7-9 7V5zM19 5v14" />
          </Icon>
        </IconButton>
        <Separator className="!h-5" />
        <div ref={speedRef} className="relative">
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={speedOpen}
            aria-label={`Speed: ${snapshot.speed} candles a second`}
            title="Replay speed"
            onClick={() => setSpeedOpen((v) => !v)}
            className="h-7 min-w-10 rounded-full px-2 font-mono text-label font-medium text-ex-text hover:bg-fg/[0.08]"
          >
            {snapshot.speed}×
          </button>
          {speedOpen && (
            <Menu label="Replay speed" align="top-start" className="w-52">
              {REPLAY_SPEEDS.map((speed) => (
                <MenuItem
                  key={speed}
                  label={`${speed}×`}
                  hint={speed < 1 ? "1 candle / 2 s" : `${speed} candle${speed === 1 ? "" : "s"} / s`}
                  checked={snapshot.speed === speed}
                  onSelect={() => {
                    store.setSpeed(speed);
                    setSpeedOpen(false);
                  }}
                />
              ))}
              <MenuSeparator />
              <MenuItem label="Pause when a trade fills or closes" checked={snapshot.pauseOnEvent} onSelect={() => store.setPauseOnEvent(!snapshot.pauseOnEvent)} />
            </Menu>
          )}
        </div>
        <Separator className="!h-5" />
        <button
          type="button"
          onClick={() => setJumpOpen(true)}
          disabled={busy}
          title="Jump ahead to a date"
          className="flex h-7 items-center gap-1.5 rounded-full px-2 font-mono text-label text-ex-text hover:bg-fg/[0.08] disabled:opacity-50"
        >
          <Icon size={13}>
            <rect x="4" y="5" width="16" height="15" rx="2" />
            <path d="M4 10h16M8 3v4M16 3v4" />
          </Icon>
          <span aria-live="off">{moment(snapshot.cursor, isDailyOrLonger(snapshot.timeframe))}</span>
        </button>
        {atEnd && <span className="pr-2 text-micro text-ex-star">Reached the present</span>}
      </div>
      <JumpDialog open={jumpOpen} cursor={snapshot.cursor} onClose={() => setJumpOpen(false)} onJump={(ms) => void store.jumpTo(ms)} />
    </>
  );
}

function JumpDialog({ open, cursor, onClose, onJump }: { open: boolean; cursor: number; onClose: () => void; onJump: (ms: number) => void }) {
  const [value, setValue] = useState(() => toLocalInput(cursor));
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setValue(toLocalInput(cursor));
    const t = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(t);
    // Opening the dialog seeds it; the replay moving meanwhile must not reset what was typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const ms = new Date(value).getTime();
  const valid = Number.isFinite(ms) && ms > cursor;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    onClose();
    onJump(Math.min(ms, Date.now()));
  };

  return (
    <Modal open={open} onClose={onClose} label="Jump ahead" className="max-w-sm" position="center">
      <form onSubmit={submit} className="space-y-3 p-5">
        <div>
          <h2 className="text-control font-semibold text-ex-text">Jump ahead</h2>
          <p className="mt-1 text-label text-ex-muted">
            The replay plays every candle up to that moment, so stops, targets and resting orders are hit exactly where they would have been.
          </p>
        </div>
        <input
          ref={inputRef}
          type="datetime-local"
          aria-label="Date and time to jump to"
          value={value}
          min={toLocalInput(cursor)}
          max={toLocalInput(Date.now())}
          onChange={(e) => setValue(e.target.value)}
          className="h-9 w-full rounded-lg border border-ex-field bg-ex-well px-2.5 font-mono text-body text-ex-text [color-scheme:dark] focus:border-ex-accent focus:outline-none light:[color-scheme:light]"
        />
        {!valid && <p className="text-label text-ex-muted">Pick a moment after the replay's current one.</p>}
        <div className="flex justify-end gap-2">
          <Button size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" size="sm" disabled={!valid}>
            Jump
          </Button>
        </div>
      </form>
    </Modal>
  );
}
