import * as PopoverPrimitive from "@radix-ui/react-popover";
import { type ComponentPropsWithoutRef, forwardRef } from "react";
import { cn } from "@/app/lib/cn";

export const Popover = PopoverPrimitive.Root;
export const PopoverTrigger = PopoverPrimitive.Trigger;
export const PopoverAnchor = PopoverPrimitive.Anchor;
export const PopoverClose = PopoverPrimitive.Close;

export const PopoverContent = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof PopoverPrimitive.Content>>(
  function PopoverContent({ className, align = "center", sideOffset = 6, ...props }, ref) {
    return (
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          ref={ref}
          align={align}
          sideOffset={sideOffset}
          collisionPadding={8}
          className={cn(
            "z-[60] w-72 rounded-lg border border-border bg-elevated p-3 text-[13px] text-text shadow-popover outline-none",
            "data-[state=open]:animate-pop-in data-[state=closed]:animate-pop-out",
            className,
          )}
          {...props}
        />
      </PopoverPrimitive.Portal>
    );
  },
);
