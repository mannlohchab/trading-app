// The Themes dialog: light/dark (ThemeSwitcher) and the style, each applied as soon as it is picked.
import { setStyle, useStyle, type UiStyle } from "../../lib/theme";
import { Button } from "./Button";
import { Modal } from "./Modal";
import { ThemeSwitcher } from "./ThemeSwitcher";

const STYLES: { id: UiStyle; label: string; hint: string }[] = [
  { id: "graphite", label: "Graphite", hint: "Dark greys, glass and colour" },
  { id: "mono", label: "Mono", hint: "Neutral, flat and framed" },
];

/** A small sketch of the layout. The colours are fixed, so each tile shows its own style in any theme. */
function Preview({ style }: { style: UiStyle }) {
  const mono = style === "mono";
  return (
    <span aria-hidden className={`flex h-[76px] w-full overflow-hidden rounded-md ${mono ? "bg-[#fafafa] py-1 pr-1" : "bg-[#0b0b0d]"}`}>
      <span className={`flex w-7 shrink-0 flex-col gap-1 px-1.5 pt-2 ${mono ? "" : "bg-[#121215]"}`}>
        <span className={`h-1 rounded-full ${mono ? "bg-[#09090b]" : "bg-[#ff8a3d]"}`} />
        <span className="h-1 rounded-full bg-[#8e8e93]/50" />
        <span className="h-1 rounded-full bg-[#8e8e93]/50" />
      </span>
      <span className={`flex flex-1 flex-col gap-1.5 p-2 ${mono ? "rounded-[4px] border border-black/10 bg-white" : ""}`}>
        <span className={`h-1.5 w-1/2 rounded-full ${mono ? "bg-[#d4d4d8]" : "bg-[#3a3a3c]"}`} />
        <span className={`flex-1 rounded-sm border ${mono ? "border-black/10 bg-[#f4f4f5]" : "border-white/10 bg-[#1c1c1e]"}`} />
        <span className={`h-2.5 w-8 self-end rounded-sm ${mono ? "bg-[#09090b]" : "bg-[#0071e3]"}`} />
      </span>
    </span>
  );
}

export function AppearanceDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const style = useStyle();
  return (
    <Modal open={open} onClose={onClose} label="Themes" position="center" className="max-w-md">
      <div className="flex max-h-[80dvh] flex-col gap-5 overflow-y-auto p-5">
        <div>
          <h2 className="text-price font-semibold text-ex-text">Themes</h2>
          <p className="text-label text-ex-muted">Changes apply straight away.</p>
        </div>
        <section className="flex flex-col gap-2">
          <h3 className="text-label font-medium text-ex-text">Appearance</h3>
          <ThemeSwitcher />
        </section>
        <section className="flex flex-col gap-2">
          <h3 className="text-label font-medium text-ex-text">Style</h3>
          <div role="radiogroup" aria-label="Style" className="grid grid-cols-2 gap-3">
            {STYLES.map((s) => {
              const selected = style === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setStyle(s.id)}
                  className={`press press--soft flex flex-col gap-2 rounded-lg border-2 p-1.5 text-left ${selected ? "border-ex-accent" : "border-ex-border hover:border-ex-border-strong"}`}
                >
                  <Preview style={s.id} />
                  <span className="px-1 pb-0.5">
                    <span className="block text-body font-medium text-ex-text">{s.label}</span>
                    <span className="block text-micro text-ex-muted">{s.hint}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>
        <Button variant="primary" className="self-end" onClick={onClose}>
          Done
        </Button>
      </div>
    </Modal>
  );
}
