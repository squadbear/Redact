// Shared classes for DropdownMenu and ContextMenu (same look, different Radix primitives).

export const menuContent =
  "z-[60] min-w-[11rem] overflow-hidden rounded-lg border border-border bg-elevated p-1 text-[13px] text-text shadow-popover " +
  "max-h-[var(--radix-dropdown-menu-content-available-height,var(--radix-context-menu-content-available-height,80vh))] overflow-y-auto " +
  "data-[state=open]:animate-pop-in data-[state=closed]:animate-pop-out";

export const menuItem =
  "relative flex h-8 cursor-default select-none items-center gap-2 rounded-md px-2 outline-none " +
  "data-[highlighted]:bg-subtle data-[disabled]:pointer-events-none data-[disabled]:opacity-45 " +
  "[&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted data-[highlighted]:[&_svg]:text-text";

export const menuItemDanger =
  "text-danger data-[highlighted]:bg-danger/10 [&_svg]:text-danger data-[highlighted]:[&_svg]:text-danger";

export const menuLabel = "px-2 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-wide text-muted";

export const menuSeparator = "-mx-1 my-1 h-px bg-border";

export const menuShortcut = "ml-auto pl-4 text-[11px] tracking-wide text-muted";
