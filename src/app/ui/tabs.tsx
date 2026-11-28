import * as TabsPrimitive from "@radix-ui/react-tabs";
import { type ComponentPropsWithoutRef, forwardRef } from "react";
import { cn } from "@/app/lib/cn";

export const Tabs = TabsPrimitive.Root;

export interface TabsListProps extends ComponentPropsWithoutRef<typeof TabsPrimitive.List> {
  /** "pill" = segmented look (default), "line" = underline tabs (panel headers), "vertical" = side navigation. */
  variant?: "pill" | "line" | "vertical";
}

export const TabsList = forwardRef<HTMLDivElement, TabsListProps>(function TabsList(
  { className, variant = "pill", ...props },
  ref,
) {
  return (
    <TabsPrimitive.List
      ref={ref}
      data-variant={variant}
      className={cn(
        "group/tabs flex shrink-0",
        variant === "pill" && "h-8 items-center gap-0.5 rounded-lg bg-subtle p-0.5",
        variant === "line" && "h-10 items-stretch gap-4 border-b border-border px-3",
        variant === "vertical" && "flex-col items-stretch gap-0.5",
        className,
      )}
      {...props}
    />
  );
});

export const TabsTrigger = forwardRef<HTMLButtonElement, ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>>(
  function TabsTrigger({ className, ...props }, ref) {
    return (
      <TabsPrimitive.Trigger
        ref={ref}
        className={cn(
          "focus-ring inline-flex select-none items-center justify-center gap-1.5 whitespace-nowrap text-[13px] font-medium text-muted transition-colors",
          "hover:text-text disabled:pointer-events-none disabled:opacity-45 [&_svg]:size-4 [&_svg]:shrink-0",
          // pill
          "group-data-[variant=pill]/tabs:h-7 group-data-[variant=pill]/tabs:flex-1 group-data-[variant=pill]/tabs:rounded-md group-data-[variant=pill]/tabs:px-2.5",
          "group-data-[variant=pill]/tabs:data-[state=active]:bg-panel group-data-[variant=pill]/tabs:data-[state=active]:text-text group-data-[variant=pill]/tabs:data-[state=active]:shadow-raised",
          "dark:group-data-[variant=pill]/tabs:data-[state=active]:bg-elevated",
          // line
          "group-data-[variant=line]/tabs:relative group-data-[variant=line]/tabs:px-0.5",
          "group-data-[variant=line]/tabs:data-[state=active]:text-text",
          "group-data-[variant=line]/tabs:after:absolute group-data-[variant=line]/tabs:after:inset-x-0 group-data-[variant=line]/tabs:after:-bottom-px group-data-[variant=line]/tabs:after:h-0.5 group-data-[variant=line]/tabs:after:rounded-full",
          "group-data-[variant=line]/tabs:data-[state=active]:after:bg-accent",
          // vertical
          "group-data-[variant=vertical]/tabs:h-8 group-data-[variant=vertical]/tabs:justify-start group-data-[variant=vertical]/tabs:rounded-md group-data-[variant=vertical]/tabs:px-2.5",
          "group-data-[variant=vertical]/tabs:hover:bg-subtle group-data-[variant=vertical]/tabs:data-[state=active]:bg-subtle group-data-[variant=vertical]/tabs:data-[state=active]:text-text",
          className,
        )}
        {...props}
      />
    );
  },
);

export const TabsContent = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof TabsPrimitive.Content>>(
  function TabsContent({ className, ...props }, ref) {
    return (
      <TabsPrimitive.Content
        ref={ref}
        className={cn("outline-none data-[state=inactive]:hidden", className)}
        {...props}
      />
    );
  },
);
