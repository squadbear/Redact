import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { createContext, type ReactNode, useContext } from "react";
import { cn } from "@/app/lib/cn";

const ProviderPresent = createContext(false);

/** App-level provider: lets adjacent tooltips open instantly after the first one (skipDelayDuration). */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <TooltipPrimitive.Provider delayDuration={400} skipDelayDuration={250}>
      <ProviderPresent.Provider value>{children}</ProviderPresent.Provider>
    </TooltipPrimitive.Provider>
  );
}

export interface TooltipProps {
  content: ReactNode;
  children: ReactNode;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  /** Disable without unmounting the trigger. */
  disabled?: boolean;
  delayDuration?: number;
  className?: string;
}

/** Tooltip around a single focusable child. Works with or without <TooltipProvider/> above it. */
export function Tooltip({
  content,
  children,
  side = "bottom",
  align = "center",
  disabled,
  delayDuration,
  className,
}: TooltipProps) {
  const hasProvider = useContext(ProviderPresent);
  if (disabled || content === null || content === undefined || content === "") return <>{children}</>;
  const tip = (
    <TooltipPrimitive.Root delayDuration={delayDuration}>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={8}
          className={cn(
            "z-[70] max-w-xs rounded-md border border-border bg-elevated px-2 py-1 text-xs leading-snug text-text shadow-popover",
            "data-[state=delayed-open]:animate-fade-in data-[state=instant-open]:animate-fade-in data-[state=closed]:animate-fade-out",
            className,
          )}
        >
          {content}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
  return hasProvider ? tip : <TooltipPrimitive.Provider delayDuration={400}>{tip}</TooltipPrimitive.Provider>;
}
