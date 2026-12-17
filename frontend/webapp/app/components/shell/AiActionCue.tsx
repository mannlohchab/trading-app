// Shown when the AI changes the screen for the user (opens a page, updates the chart): an aurora
// glow around the window, a light sweeping across the top edge, and a pill saying what it did.
// Only opacity and transform animate (styles: `.ai-cue*` in app.css).
import { useAiCue } from "../../lib/ai-cue";
import { AuroraOrb } from "../ui/Aurora";

export function AiActionCue() {
  const cue = useAiCue();
  if (!cue) return null;
  return (
    <div key={cue.id} className="ai-cue" aria-live="polite" role="status">
      <span className="ai-cue__frame" />
      <span className="ai-cue__sweep" />
      <div className="ai-cue__pill lg lg--strong lg-blur">
        <AuroraOrb className="size-4 animate-spin [animation-duration:2.4s]" />
        <span className="text-body font-medium text-ex-text">{cue.title}</span>
        {cue.detail && <span className="font-mono text-label text-ex-muted">{cue.detail}</span>}
      </div>
    </div>
  );
}
