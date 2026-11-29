import {
  Cpu,
  Ellipsis,
  HardDrive,
  LogOut,
  Replace,
  Search,
  Settings,
  SlidersHorizontal,
  VenetianMask,
} from "lucide-react";
import { useEffect, useRef } from "react";
import { EndSessionControl } from "@/app/features/incognito";
import { openIncognito } from "@/app/lib/incognito";
import { useUi } from "@/app/state/ui";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/app/ui";
import { ThemeMenuItems } from "./ThemeToggle";

export function MobileMenu({ incognito, canExport }: { incognito: boolean; canExport: boolean }) {
  const openDialog = useUi((s) => s.openDialog);
  const openSettings = useUi((s) => s.openSettings);
  const dialogOpen = useUi((s) => Object.values(s.dialogs).some(Boolean));
  const trigger = useRef<HTMLButtonElement>(null);
  const afterClose = useRef<() => void>(undefined);
  const returnToMenu = useRef(false);

  useEffect(() => {
    if (dialogOpen || !returnToMenu.current) return;
    returnToMenu.current = false;
    // A command may launch another dialog or panel instead of returning to the workspace.
    if (!document.querySelector('[role="dialog"][data-state="open"]')) trigger.current?.focus();
  }, [dialogOpen]);

  const selectDialog = (action: () => void) => () => {
    afterClose.current = action;
  };

  const menu = (endSession?: () => void) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button ref={trigger} variant="ghost" size="icon" aria-label="More actions" className="size-11">
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-56 overscroll-contain [&_[role^=menuitem]]:h-11"
        onCloseAutoFocus={(event) => {
          const action = afterClose.current;
          if (!action) return;
          afterClose.current = undefined;
          // Restore the persistent trigger before opening the dialog; the selected menu item is about to unmount.
          event.preventDefault();
          trigger.current?.focus();
          action();
          returnToMenu.current = Object.values(useUi.getState().dialogs).some(Boolean);
        }}
      >
        <DropdownMenuItem icon={<Search />} onSelect={selectDialog(() => openDialog("command"))}>
          Search or jump to…
        </DropdownMenuItem>
        <DropdownMenuItem icon={<Replace />} onSelect={selectDialog(() => openDialog("restoreReply"))}>
          Restore agent reply
        </DropdownMenuItem>
        <DropdownMenuItem icon={<Settings />} onSelect={selectDialog(() => openSettings())}>
          Settings
        </DropdownMenuItem>
        <DropdownMenuItem icon={<Cpu />} onSelect={selectDialog(() => openSettings("performance"))}>
          Detection model
        </DropdownMenuItem>
        {endSession ? (
          <DropdownMenuItem
            disabled={!canExport}
            icon={<SlidersHorizontal />}
            onSelect={selectDialog(() => openDialog("export"))}
          >
            More export options…
          </DropdownMenuItem>
        ) : (
          <>
            <DropdownMenuItem icon={<HardDrive />} onSelect={selectDialog(() => openSettings("storage"))}>
              Storage
            </DropdownMenuItem>
            <DropdownMenuItem icon={<VenetianMask />} onSelect={openIncognito}>
              New incognito session
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Theme</DropdownMenuLabel>
        <ThemeMenuItems />
        {endSession && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem destructive icon={<LogOut />} onSelect={selectDialog(endSession)}>
              End session
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return incognito ? <EndSessionControl>{menu}</EndSessionControl> : menu();
}
