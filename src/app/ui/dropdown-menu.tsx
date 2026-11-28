import * as Menu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronRight } from "lucide-react";
import { type ComponentPropsWithoutRef, forwardRef, type ReactNode } from "react";
import { cn } from "@/app/lib/cn";
import { menuContent, menuItem, menuItemDanger, menuLabel, menuSeparator, menuShortcut } from "./menu-styles";

export const DropdownMenu = Menu.Root;
export const DropdownMenuTrigger = Menu.Trigger;
export const DropdownMenuGroup = Menu.Group;
export const DropdownMenuSub = Menu.Sub;
export const DropdownMenuRadioGroup = Menu.RadioGroup;

export const DropdownMenuContent = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Menu.Content>>(
  function DropdownMenuContent({ className, sideOffset = 6, align = "start", ...props }, ref) {
    return (
      <Menu.Portal>
        <Menu.Content
          ref={ref}
          sideOffset={sideOffset}
          align={align}
          collisionPadding={8}
          className={cn(menuContent, className)}
          {...props}
        />
      </Menu.Portal>
    );
  },
);

export interface DropdownMenuItemProps extends ComponentPropsWithoutRef<typeof Menu.Item> {
  icon?: ReactNode;
  shortcut?: ReactNode;
  destructive?: boolean;
}

export const DropdownMenuItem = forwardRef<HTMLDivElement, DropdownMenuItemProps>(function DropdownMenuItem(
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

export const DropdownMenuCheckboxItem = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Menu.CheckboxItem>>(
  function DropdownMenuCheckboxItem({ className, children, ...props }, ref) {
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

export const DropdownMenuRadioItem = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Menu.RadioItem>>(
  function DropdownMenuRadioItem({ className, children, ...props }, ref) {
    return (
      <Menu.RadioItem ref={ref} className={cn(menuItem, "pl-7", className)} {...props}>
        <span className="absolute left-2 flex size-4 items-center justify-center">
          <Menu.ItemIndicator>
            <Check className="!text-accent" />
          </Menu.ItemIndicator>
        </span>
        {children}
      </Menu.RadioItem>
    );
  },
);

export const DropdownMenuLabel = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Menu.Label>>(
  function DropdownMenuLabel({ className, ...props }, ref) {
    return <Menu.Label ref={ref} className={cn(menuLabel, className)} {...props} />;
  },
);

export const DropdownMenuSeparator = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Menu.Separator>>(
  function DropdownMenuSeparator({ className, ...props }, ref) {
    return <Menu.Separator ref={ref} className={cn(menuSeparator, className)} {...props} />;
  },
);

export const DropdownMenuSubTrigger = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof Menu.SubTrigger> & { icon?: ReactNode }
>(function DropdownMenuSubTrigger({ className, icon, children, ...props }, ref) {
  return (
    <Menu.SubTrigger ref={ref} className={cn(menuItem, "data-[state=open]:bg-subtle", className)} {...props}>
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      <ChevronRight className="ml-auto" />
    </Menu.SubTrigger>
  );
});

export const DropdownMenuSubContent = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Menu.SubContent>>(
  function DropdownMenuSubContent({ className, ...props }, ref) {
    return (
      <Menu.Portal>
        <Menu.SubContent
          ref={ref}
          sideOffset={4}
          collisionPadding={8}
          className={cn(menuContent, className)}
          {...props}
        />
      </Menu.Portal>
    );
  },
);
