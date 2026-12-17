// Bar replay controls, floated over the chart while a replay is running. The replay itself
// (truncating the bars and stepping forward) lives in TradingChart.
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { Separator } from "../ui/Separator";

export const REPLAY_SPEEDS = [0.5, 1, 2, 5] as const;
export type ReplaySpeed = (typeof REPLAY_SPEEDS)[number];

export function ReplayBar({
  playing,
  speed,
  position,
  total,
  onPlayPause,
  onStep,
  onSpeed,
  onRestart,
  onExit,
}: {
  playing: boolean;
  speed: ReplaySpeed;
  /** Bars currently shown. */
  position: number;
  total: number;
  onPlayPause: () => void;
  onStep: () => void;
  onSpeed: (speed: ReplaySpeed) => void;
  onRestart: () => void;
  onExit: () => void;
}) {
  const done = position >= total;
  return (
    <div
      role="toolbar"
      aria-label="Bar replay"
      className="absolute bottom-12 left-1/2 z-(--z-raised) flex -translate-x-1/2 items-center gap-1 lg lg--strong lg-blur lg-rim pop-in rounded-full px-2.5 py-1.5" style={{ "--origin": "bottom center", "--pop-y": "6px" } as React.CSSProperties}
    >
      <span className="pr-1 text-label font-medium text-ex-text">Replay</span>
      <Separator className="!h-5" />
      <IconButton label="Restart from the first bar" onClick={onRestart}>
        <Icon size={15} strokeWidth={1.8}>
          <path d="M5 4v16M19 5l-9 7 9 7V5z" />
        </Icon>
      </IconButton>
      <IconButton label={playing ? "Pause" : done ? "Replay finished" : "Play"} disabled={done && !playing} onClick={onPlayPause}>
        <Icon size={15} strokeWidth={1.8}>
          {playing ? <path d="M9 5v14M15 5v14" /> : <path d="M7 5l12 7-12 7V5z" />}
        </Icon>
      </IconButton>
      <IconButton label="Forward one bar" disabled={done} onClick={onStep}>
        <Icon size={15} strokeWidth={1.8}>
          <path d="M5 5l9 7-9 7V5zM19 5v14" />
        </Icon>
      </IconButton>
      <Separator className="!h-5" />
      <div role="group" aria-label="Replay speed" className="flex items-center">
        {REPLAY_SPEEDS.map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={speed === s}
            onClick={() => onSpeed(s)}
            className={`h-6 rounded px-1.5 text-label font-medium ${
              speed === s ? "text-ex-accent" : "text-ex-muted hover:bg-ex-hover hover:text-ex-text"
            }`}
          >
            {s}×
          </button>
        ))}
      </div>
      <Separator className="!h-5" />
      <span className="px-1 font-mono text-micro text-ex-muted" aria-live="off">
        {Math.min(position, total)}/{total}
      </span>
      <button
        type="button"
        onClick={onExit}
        className="h-6 rounded border border-ex-border-strong px-2 text-label font-medium text-ex-text hover:bg-ex-hover"
      >
        Exit
      </button>
    </div>
  );
}
