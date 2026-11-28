import * as Menu from "@radix-ui/react-context-menu";
import { Check, ChevronRight } from "lucide-react";
import { type ComponentPropsWithoutRef, forwardRef, type ReactNode } from "react";
import { cn } from "@/app/lib/cn";
import { menuContent, menuItem, menuItemDanger, menuLabel, menuSeparator, menuShortcut } from "./menu-styles";

export const ContextMenu = Menu.Root;
export const ContextMenuTrigger = Menu.Trigger;
export const ContextMenuGroup = Menu.Group;
export const ContextMenuSub = Menu.Sub;
export const ContextMenuRadioGroup = Menu.RadioGroup;

export const ContextMenuContent = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Menu.Content>>(
  function ContextMenuContent({ className, ...props }, ref) {
    return (
      <Menu.Portal>
        <Menu.Content ref={ref} collisionPadding={8} className={cn(menuContent, className)} {...props} />
      </Menu.Portal>
    );
  },
);

export interface ContextMenuItemProps extends ComponentPropsWithoutRef<typeof Menu.Item> {
  icon?: ReactNode;
  shortcut?: ReactNode;
  destructive?: boolean;
}

export const ContextMenuItem = forwardRef<HTMLDivElement, ContextMenuItemProps>(function ContextMenuItem(
  { className, icon, shortcut, destructive, children, ...props },
  ref,
) {
  return (
    <Menu.Item ref={ref} className={cn(menuItem, destructive && menuItemDanger, className)} {...props}>
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {shortcut && <span className={menuShortcut}>{shortcut}</span>}
    </Menu.Item>
  );
});

export const ContextMenuCheckboxItem = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Menu.CheckboxItem>>(
  function ContextMenuCheckboxItem({ className, children, ...props }, ref) {
    return (
      <Menu.CheckboxItem ref={ref} className={cn(menuItem, "pl-7", className)} {...props}>
        <span className="absolute left-2 flex size-4 items-center justify-center">
          <Menu.ItemIndicator>
            <Check className="!text-accent" />
          </Menu.ItemIndicator>
        </span>
        {children}
      </Menu.CheckboxItem>
    );
  },
);

export const ContextMenuLabel = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Menu.Label>>(
  function ContextMenuLabel({ className, ...props }, ref) {
    return <Menu.Label ref={ref} className={cn(menuLabel, className)} {...props} />;
  },
);

export const ContextMenuSeparator = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Menu.Separator>>(
  function ContextMenuSeparator({ className, ...props }, ref) {
    return <Menu.Separator ref={ref} className={cn(menuSeparator, className)} {...props} />;
  },
);

export const ContextMenuSubTrigger = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof Menu.SubTrigger> & { icon?: ReactNode }
>(function ContextMenuSubTrigger({ className, icon, children, ...props }, ref) {
  return (
    <Menu.SubTrigger ref={ref} className={cn(menuItem, "data-[state=open]:bg-subtle", className)} {...props}>
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      <ChevronRight className="ml-auto" />
    </Menu.SubTrigger>
  );
});

export const ContextMenuSubContent = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Menu.SubContent>>(
  function ContextMenuSubContent({ className, ...props }, ref) {
    return (
      <Menu.Portal>
        <Menu.SubContent ref={ref} collisionPadding={8} className={cn(menuContent, className)} {...props} />
      </Menu.Portal>
    );
  },
);
