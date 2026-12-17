import { useRef, type KeyboardEvent, type PointerEvent } from "react";

/**
 * Drag handle between two areas. `axis="x"` resizes a width (a vertical bar), `axis="y"` a height.
 * `grow` is the drag direction that makes the area bigger: a panel on the right grows when dragged
 * left. Arrow keys step by 16 px (64 with Shift); double-click restores the default.
 */
export function Splitter({
  axis,
  grow,
  value,
  min,
  max,
  defaultValue,
  onChange,
  label,
  className = "",
}: {
  axis: "x" | "y";
  grow: "left" | "right" | "up" | "down";
  value: number;
  min: number;
  max: number;
  defaultValue: number;
  onChange: (value: number) => void;
  label: string;
  className?: string;
}) {
  const drag = useRef<{ start: number; value: number } | null>(null);
  const sign = grow === "left" || grow === "up" ? -1 : 1;
  const clamp = (v: number) => Math.min(max, Math.max(min, Math.round(v)));

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { start: axis === "x" ? e.clientX : e.clientY, value };
    document.body.style.cursor = axis === "x" ? "col-resize" : "row-resize";
    document.body.style.userSelect = "none";
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const pos = axis === "x" ? e.clientX : e.clientY;
    onChange(clamp(d.value + sign * (pos - d.start)));
  };
  const end = () => {
    drag.current = null;
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 64 : 16;
    const bigger = axis === "x" ? (sign < 0 ? "ArrowLeft" : "ArrowRight") : sign < 0 ? "ArrowUp" : "ArrowDown";
    const smaller = axis === "x" ? (sign < 0 ? "ArrowRight" : "ArrowLeft") : sign < 0 ? "ArrowDown" : "ArrowUp";
    let next: number | null = null;
    if (e.key === bigger) next = value + step;
    else if (e.key === smaller) next = value - step;
    else if (e.key === "Home") next = min;
    else if (e.key === "End") next = max;
    else if (e.key === "Enter") next = defaultValue;
    if (next === null) return;
    e.preventDefault();
    onChange(clamp(next));
  };

  return (
    <div
      role="separator"
      aria-label={label}
      aria-orientation={axis === "x" ? "vertical" : "horizontal"}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={() => onChange(clamp(defaultValue))}
      onKeyDown={onKeyDown}
      className={`group absolute z-(--z-raised) touch-none outline-none ${
        axis === "x" ? "inset-y-0 w-2 -translate-x-1/2 cursor-col-resize" : "inset-x-0 h-2 -translate-y-1/2 cursor-row-resize"
      } ${className}`}
    >
      <span
        aria-hidden
        className={`absolute bg-ex-accent opacity-0 transition-opacity group-hover:opacity-60 group-focus-visible:opacity-100 group-active:opacity-100 ${
          axis === "x" ? "inset-y-0 left-1/2 w-0.5 -translate-x-1/2" : "inset-x-0 top-1/2 h-0.5 -translate-y-1/2"
        }`}
      />
    </div>
  );
}
