// The product tour (steps in lib/tour.ts): a card that walks a new user through the app, opening
// each page and lighting up the part it talks about. It starts by itself on the AI home until the
// user finishes or skips it, and again from the account menu. The app behind it can't be used
// meanwhile, so a stray click or key can't place an order or close the tour.
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router";
import { useAuth } from "../../lib/auth";
import { isTourDue, onStartTour, placeCard, saveTourSeen, TOUR_STEPS, type Box } from "../../lib/tour";
import { Button } from "../ui/Button";
import { useDismiss } from "../ui/dismiss";

export function ProductTour() {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const checked = useRef<string | null>(null);
  const onHome = pathname === "/home";

  useEffect(() => onStartTour(() => setOpen(true)), []);

  // One check per visit, once the user is on the AI home (where sign-in lands).
  useEffect(() => {
    if (!user || !onHome || checked.current === user.id) return;
    checked.current = user.id;
    isTourDue().then(
      (due) => due && setOpen(true),
      () => {}, // no answer: ask again on the next visit
    );
  }, [user, onHome]);

  if (!open) return null;
  return (
    <Tour
      onClose={() => {
        setOpen(false);
        saveTourSeen().catch(() => {}); // not saved: the tour is offered again on the next visit
      }}
    />
  );
}

/** How long a step waits for its page to show the target before settling for a card in the middle. */
const TARGET_WAIT_MS = 800;
const PAD = 5;
const EDGE = 3;

/** The area covering every visible match, or null. */
function findTarget(selector: string): Box | null {
  let box: { l: number; t: number; r: number; b: number } | null = null;
  for (const el of document.querySelectorAll(selector)) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    box = box
      ? { l: Math.min(box.l, r.left), t: Math.min(box.t, r.top), r: Math.max(box.r, r.right), b: Math.max(box.b, r.bottom) }
      : { l: r.left, t: r.top, r: r.right, b: r.bottom };
  }
  if (!box || box.r <= 0 || box.b <= 0 || box.l >= innerWidth || box.t >= innerHeight) return null;
  // Padded, but kept inside the window so the outline shows on every side.
  const left = Math.max(EDGE, box.l - PAD);
  const top = Math.max(EDGE, box.t - PAD);
  return { left, top, width: Math.min(innerWidth - EDGE, box.r + PAD) - left, height: Math.min(innerHeight - EDGE, box.b + PAD) - top };
}

type Layout = { target: Box | null; card: { left: number; top: number } };

function Tour({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [index, setIndex] = useState(0);
  const [layout, setLayout] = useState<Layout | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const id = useId();
  const step = TOUR_STEPS[index];
  const last = index === TOUR_STEPS.length - 1;

  // Escape skips the tour; a click anywhere on it counts as inside.
  useDismiss(true, onClose, [root]);

  useEffect(() => {
    const shell = document.querySelector<HTMLElement>(".app-shell");
    if (!shell) return;
    shell.inert = true;
    return () => {
      shell.inert = false;
    };
  }, []);

  useEffect(() => {
    if (step.page && step.page !== pathname) void navigate(step.page);
    // Only when the step changes: a page that redirects must not be fought over.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  // Focus only takes once the card is placed: until then it is hidden.
  const placed = layout !== null;
  useEffect(() => next.current?.focus({ preventScroll: true }), [index, placed]);

  // Follow the target every frame while the tour is open: pages load, sidebars slide, windows resize.
  useLayoutEffect(() => {
    let frame = 0;
    let shown = "";
    let scrolled = false;
    const started = performance.now();
    const place = () => {
      frame = requestAnimationFrame(place);
      const el = card.current;
      if (!el) return;
      if (step.target && !scrolled) {
        const first = document.querySelector(step.target);
        if (first) {
          first.scrollIntoView({ block: "nearest", inline: "nearest" });
          scrolled = true;
        }
      }
      const target = step.target ? findTarget(step.target) : null;
      if (step.target && !target && performance.now() - started < TARGET_WAIT_MS) return;
      const now: Layout = { target, card: placeCard(target, { width: el.offsetWidth, height: el.offsetHeight }, { width: innerWidth, height: innerHeight }) };
      const key = JSON.stringify(now);
      if (key === shown) return;
      shown = key;
      setLayout(now);
    };
    place();
    return () => cancelAnimationFrame(frame);
  }, [step]);

  const go = (to: number) => setIndex(Math.max(0, Math.min(TOUR_STEPS.length - 1, to)));

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "ArrowRight" && !last) go(index + 1);
    else if (e.key === "ArrowLeft") go(index - 1);
    else if (e.key === "Tab") {
      const buttons = Array.from(card.current?.querySelectorAll<HTMLElement>("button") ?? []);
      const at = buttons.indexOf(document.activeElement as HTMLElement);
      buttons[(at + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus();
    } else return;
    e.preventDefault();
  };

  const target = layout?.target;

  return createPortal(
    <div ref={root} onKeyDown={onKeyDown} className="backdrop-in fixed inset-0 z-(--z-modal) overflow-hidden">
      {/* The lit area is a hole: its own huge shadow dims everything around it. */}
      <div
        aria-hidden
        className={`pointer-events-none absolute rounded-xl shadow-[0_0_0_200vmax_rgb(0_0_0/0.5)] transition-[left,top,width,height] duration-300 ease-(--ease-out) light:shadow-[0_0_0_200vmax_rgb(0_0_0/0.4)] motion-reduce:transition-none ${target ? "outline-2 outline-ex-accent" : ""}`}
        style={target ?? { left: "50%", top: "50%", width: 0, height: 0 }}
      />
      <div
        ref={card}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-body`}
        className="mono-ui absolute w-[min(340px,calc(100vw-24px))] rounded-2xl border border-ex-border-strong bg-ex-panel p-5 text-ex-text shadow-2xl transition-[left,top] duration-300 ease-(--ease-out) motion-reduce:transition-none"
        style={layout ? layout.card : { left: 0, top: 0, visibility: "hidden" }}
      >
        <div aria-live="polite">
          <p className="text-label text-ex-muted">
            {index + 1} of {TOUR_STEPS.length}
          </p>
          <h2 id={`${id}-title`} className="mt-1 text-control font-semibold">
            {step.title}
          </h2>
          <p id={`${id}-body`} className="mt-1.5 text-body text-ex-text-2">
            {step.body}
          </p>
        </div>
        <div className="mt-4 flex items-center gap-2">
          {!last && (
            <Button variant="ghost" onClick={onClose} className="-ml-3 text-ex-muted">
              Skip tour
            </Button>
          )}
          <span className="grow" />
          {index > 0 && <Button onClick={() => go(index - 1)}>Back</Button>}
          <Button ref={next} variant="primary" onClick={() => (last ? onClose() : go(index + 1))}>
            {last ? "Done" : index === 0 ? "Start" : "Next"}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
