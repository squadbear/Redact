// Form controls: Switch, Checkbox, Select, Segmented.
import * as CheckboxPrimitive from "@radix-ui/react-checkbox";
import * as SelectPrimitive from "@radix-ui/react-select";
import * as SwitchPrimitive from "@radix-ui/react-switch";
import * as ToggleGroup from "@radix-ui/react-toggle-group";
import { Check, ChevronDown, Minus } from "lucide-react";
import { type ComponentPropsWithoutRef, forwardRef, type ReactNode } from "react";
import { cn } from "@/app/lib/cn";

export const Switch = forwardRef<
  HTMLButtonElement,
  ComponentPropsWithoutRef<typeof SwitchPrimitive.Root> & { size?: "sm" | "md" }
>(function Switch({ className, size = "md", ...props }, ref) {
  return (
    <SwitchPrimitive.Root
      ref={ref}
      className={cn(
        "focus-ring peer inline-flex shrink-0 items-center rounded-full border border-transparent p-0.5 transition-colors duration-150",
        "bg-border-strong data-[state=checked]:bg-accent disabled:cursor-not-allowed disabled:opacity-45",
        size === "md" ? "h-5 w-9" : "h-4 w-7",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        className={cn(
          "pointer-events-none block rounded-full bg-white shadow-sm ring-0 transition-transform duration-150",
          size === "md" ? "size-4 data-[state=checked]:translate-x-4" : "size-3 data-[state=checked]:translate-x-3",
        )}
      />
    </SwitchPrimitive.Root>
  );
});

export const Checkbox = forwardRef<HTMLButtonElement, ComponentPropsWithoutRef<typeof CheckboxPrimitive.Root>>(
  function Checkbox({ className, ...props }, ref) {
    return (
      <CheckboxPrimitive.Root
        ref={ref}
        className={cn(
          "focus-ring peer grid size-4 shrink-0 place-items-center rounded-[4px] border border-border-strong bg-panel shadow-raised transition-colors",
          "data-[state=checked]:border-accent data-[state=checked]:bg-accent data-[state=checked]:text-accent-fg",
          "data-[state=indeterminate]:border-accent data-[state=indeterminate]:bg-accent data-[state=indeterminate]:text-accent-fg",
          "disabled:cursor-not-allowed disabled:opacity-45",
          className,
        )}
        {...props}
      >
        <CheckboxPrimitive.Indicator className="grid place-items-center">
          {props.checked === "indeterminate" ? (
            <Minus className="size-3" strokeWidth={3} />
          ) : (
            <Check className="size-3" strokeWidth={3} />
          )}
        </CheckboxPrimitive.Indicator>
      </CheckboxPrimitive.Root>
    );
  },
);

export interface SelectOption<V extends string = string> {
  value: V;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
}

export interface SelectProps<V extends string = string> {
  value: V | undefined;
  onValueChange(value: V): void;
  options: ReadonlyArray<SelectOption<V>>;
  placeholder?: string;
  disabled?: boolean;
  size?: "sm" | "md";
  className?: string;
  id?: string;
  "aria-label"?: string;
}

/** Simple select: options in, value out. */
export function Select<V extends string = string>({
  value,
  onValueChange,
  options,
  placeholder = "Select…",
  disabled,
  size = "md",
  className,
  id,
  "aria-label": ariaLabel,
}: SelectProps<V>) {
  return (
    <SelectPrimitive.Root value={value} onValueChange={(v) => onValueChange(v as V)} disabled={disabled}>
      <SelectPrimitive.Trigger
        id={id}
        aria-label={ariaLabel}
        className={cn(
          "focus-ring inline-flex min-w-0 items-center justify-between gap-2 rounded-md border border-border bg-panel text-left text-text shadow-raised",
          "hover:border-border-strong data-[placeholder]:text-muted disabled:cursor-not-allowed disabled:opacity-45",
          size === "sm" ? "h-7 px-2 text-xs" : "h-8 px-2.5 text-[13px]",
          className,
        )}
      >
        <span className="truncate">
          <SelectPrimitive.Value placeholder={placeholder} />
        </span>
        <SelectPrimitive.Icon asChild>
          <ChevronDown className="size-3.5 shrink-0 text-muted" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          sideOffset={4}
          collisionPadding={8}
          className={cn(
            "z-[80] max-h-[var(--radix-select-content-available-height)] min-w-[var(--radix-select-trigger-width)] overflow-hidden",
            "rounded-lg border border-border bg-elevated text-[13px] text-text shadow-popover",
            "data-[state=open]:animate-pop-in data-[state=closed]:animate-pop-out",
          )}
        >
          <SelectPrimitive.Viewport className="p-1">
            {options.map((o) => (
              <SelectPrimitive.Item
                key={o.value}
                value={o.value}
                disabled={o.disabled}
                className={cn(
                  "relative flex min-h-8 cursor-default select-none flex-col justify-center rounded-md py-1 pl-7 pr-2 outline-none",
                  "data-[highlighted]:bg-subtle data-[disabled]:pointer-events-none data-[disabled]:opacity-45",
                )}
              >
                <span className="absolute left-2 top-2 flex size-4 items-center justify-center">
                  <SelectPrimitive.ItemIndicator>
                    <Check className="size-3.5 text-accent" />
                  </SelectPrimitive.ItemIndicator>
                </span>
                <SelectPrimitive.ItemText>{o.label}</SelectPrimitive.ItemText>
                {o.description && <span className="text-xs leading-snug text-muted">{o.description}</span>}
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}

export interface SegmentedOption<V extends string = string> {
  value: V;
  label: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
  title?: string;
}

export interface SegmentedProps<V extends string = string> {
  value: V;
  onChange(value: V): void;
  options: ReadonlyArray<SegmentedOption<V>>;
  size?: "sm" | "md";
  /** Stretch options to fill the container width. */
  fill?: boolean;
  /** Hide text labels (icons only; labels become aria-labels + titles). */
  iconOnly?: boolean;
  className?: string;
  "aria-label"?: string;
}

/** Single-choice segmented control (Radix ToggleGroup: arrow keys move between options). */
export function Segmented<V extends string = string>({
  value,
  onChange,
  options,
  size = "md",
  fill,
  iconOnly,
  className,
  "aria-label": ariaLabel,
}: SegmentedProps<V>) {
  return (
    <ToggleGroup.Root
      type="single"
      value={value}
      onValueChange={(v) => {
        if (v) onChange(v as V);
      }}
      aria-label={ariaLabel}
      className={cn(
        "inline-flex items-center gap-0.5 rounded-lg bg-subtle p-0.5",
        size === "sm" ? "h-7" : "h-8",
        fill && "flex w-full",
        className,
      )}
    >
      {options.map((o) => (
        <ToggleGroup.Item
          key={o.value}
          value={o.value}
          disabled={o.disabled}
          aria-label={iconOnly && typeof o.label === "string" ? o.label : undefined}
          title={o.title ?? (iconOnly && typeof o.label === "string" ? o.label : undefined)}
          className={cn(
            "focus-ring inline-flex select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium text-muted transition-colors",
            "hover:text-text data-[state=on]:bg-panel data-[state=on]:text-text data-[state=on]:shadow-raised dark:data-[state=on]:bg-elevated",
            "disabled:pointer-events-none disabled:opacity-45 [&_svg]:shrink-0",
            size === "sm" ? "h-6 px-2 text-xs [&_svg]:size-3.5" : "h-7 px-2.5 text-[13px] [&_svg]:size-4",
            iconOnly && (size === "sm" ? "w-6 px-0" : "w-7 px-0"),
            fill && "flex-1",
          )}
        >
          {o.icon}
          {!iconOnly && o.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}
