import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { type ButtonHTMLAttributes, forwardRef, type ReactNode } from "react";
import { cn } from "@/app/lib/cn";
import { Tooltip } from "./tooltip";

export const buttonVariants = cva(
  "focus-ring inline-flex shrink-0 select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium " +
    "transition-[background-color,border-color,color,box-shadow,opacity] duration-100 " +
    "disabled:pointer-events-none disabled:opacity-45 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary: "bg-accent text-accent-fg shadow-raised hover:bg-accent/90 active:bg-accent/85",
        secondary: "border border-border bg-panel text-text shadow-raised hover:bg-subtle active:bg-subtle/70",
        ghost:
          "text-muted hover:bg-subtle hover:text-text active:bg-subtle/70 data-[state=open]:bg-subtle data-[state=open]:text-text",
        danger: "bg-danger text-white shadow-raised hover:bg-danger/90 active:bg-danger/85",
        outline: "border border-border-strong bg-transparent text-text hover:bg-subtle hover:border-border-strong",
      },
      size: {
        sm: "h-7 px-2.5 text-xs [&_svg]:size-3.5",
        md: "h-8 px-3 text-[13px] [&_svg]:size-4",
        icon: "size-8 [&_svg]:size-4",
        "icon-sm": "size-7 [&_svg]:size-3.5",
      },
    },
    defaultVariants: { variant: "secondary", size: "md" },
  },
);

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  /** Render the child element with button styles (e.g. an <a>). */
  asChild?: boolean;
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, asChild, loading, disabled, children, type, ...props },
  ref,
) {
  if (asChild) {
    return (
      <Slot ref={ref} className={cn(buttonVariants({ variant, size }), className)} {...props}>
        {children}
      </Slot>
    );
  }
  return (
    <button
      ref={ref}
      type={type ?? "button"}
      className={cn(buttonVariants({ variant, size }), className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading && (
        <span aria-hidden className="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" />
      )}
      {children}
    </button>
  );
});

export interface IconButtonProps extends Omit<ButtonProps, "children" | "size"> {
  /** Accessible name, also shown as the tooltip. */
  label: string;
  /** Extra tooltip content such as a shortcut hint. */
  shortcut?: ReactNode;
  icon: ReactNode;
  size?: "icon" | "icon-sm";
  tooltipSide?: "top" | "right" | "bottom" | "left";
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, shortcut, icon, variant = "ghost", size = "icon", tooltipSide, ...props },
  ref,
) {
  return (
    <Tooltip
      content={
        shortcut ? (
          <span className="flex items-center gap-2">
            {label}
            {shortcut}
          </span>
        ) : (
          label
        )
      }
      side={tooltipSide}
    >
      <Button ref={ref} variant={variant} size={size} aria-label={label} {...props}>
        {icon}
      </Button>
    </Tooltip>
  );
});
