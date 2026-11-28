import { isIncognito } from "@/app/lib/incognito";
import { useUi } from "@/app/state/ui";
import { Dialog, DialogContent, Kbd } from "@/app/ui";
import { SHORTCUTS as ALL_SHORTCUTS } from "./keymap";

export function ShortcutsDialog() {
  const open = useUi((s) => s.dialogs.shortcuts);
  const openDialog = useUi((s) => s.openDialog);
  const SHORTCUTS = ALL_SHORTCUTS.filter((s) => !s.incognitoOnly || isIncognito());
  const groups = [...new Set(SHORTCUTS.map((s) => s.group))];
  return (
    <Dialog open={open} onOpenChange={(o) => openDialog("shortcuts", o)}>
      <DialogContent size="sm" title="Keyboard shortcuts">
        <div className="flex flex-col gap-4">
          {groups.map((g) => (
            <section key={g} className="flex flex-col gap-1">
              <h3 className="pb-1 text-[11px] font-medium uppercase tracking-wide text-muted">{g}</h3>
              {SHORTCUTS.filter((s) => s.group === g).map((s) => (
                <div key={s.description} className="flex h-8 items-center justify-between gap-4 text-[13px]">
                  <span>{s.description}</span>
                  <Kbd keys={s.keys} />
                </div>
              ))}
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
