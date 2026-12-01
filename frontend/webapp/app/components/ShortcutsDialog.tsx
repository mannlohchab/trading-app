import { displayKeys, useShortcutList, type Shortcut } from "../lib/shortcuts";
import { Kbd } from "./ui/Icon";
import { Modal } from "./ui/Modal";

/** Shortcuts that aren't single registry entries but still worth listing. */
const EXTRA: Pick<Shortcut, "keys" | "description" | "group">[] = [
  { keys: "Esc", description: "Close a menu or dialog, cancel the drawing tool, deselect", group: "General" },
  { keys: "Del", description: "Delete the selected drawing", group: "Drawing" },
  { keys: "Enter", description: "Finish a path", group: "Drawing" },
];

const GROUPS: Shortcut["group"][] = ["General", "Chart", "Drawing", "Panels"];

/** The "?" cheat sheet: every registered shortcut, grouped. */
export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const registered = useShortcutList();
  const all = [...registered.map(({ keys, description, group }) => ({ keys, description, group })), ...EXTRA];
  return (
    <Modal open={open} onClose={onClose} label="Keyboard shortcuts" className="max-w-2xl" position="center">
      <div className="flex h-11 items-center border-b border-ex-border px-4">
        <h2 className="text-control font-semibold text-ex-text">Keyboard shortcuts</h2>
      </div>
      <div className="grid max-h-[70vh] gap-x-8 gap-y-5 overflow-y-auto p-4 sm:grid-cols-2">
        {GROUPS.map((group) => {
          const rows = all.filter((s) => s.group === group);
          if (!rows.length) return null;
          return (
            <section key={group}>
              <h3 className="mb-2 text-micro font-semibold uppercase tracking-wide text-ex-muted">{group}</h3>
              <dl className="space-y-1.5">
                {rows.map((s) => (
                  <div key={`${s.keys}-${s.description}`} className="flex items-center justify-between gap-3 text-body">
                    <dt className="text-ex-text">{s.description}</dt>
                    <dd className="flex shrink-0 gap-1">
                      {displayKeys(s.keys)
                        .split(" / ")
                        .map((k) => (
                          <Kbd key={k}>{k}</Kbd>
                        ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          );
        })}
      </div>
    </Modal>
  );
}
