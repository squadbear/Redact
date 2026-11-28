import { Search, X } from "lucide-react";
import {
  forwardRef,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
  useImperativeHandle,
  useRef,
} from "react";
import { cn } from "@/app/lib/cn";

const fieldBase =
  "w-full min-w-0 rounded-md border border-border bg-panel text-[13px] text-text placeholder:text-muted/80 shadow-raised " +
  "transition-[border-color,box-shadow] duration-100 outline-none " +
  "hover:border-border-strong focus-visible:border-accent focus-visible:ring-3 focus-visible:ring-accent/20 " +
  "disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-danger aria-[invalid=true]:ring-danger/20";

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
  size?: "sm" | "md";
  /** Optional element rendered inside the field on the left (icon). */
  leading?: ReactNode;
  /** Optional element rendered inside the field on the right (unit, button). */
  trailing?: ReactNode;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { className, size = "md", leading, trailing, ...props },
  ref,
) {
  const input = (
    <input
      ref={ref}
      className={cn(
        fieldBase,
        size === "sm" ? "h-7 px-2 text-xs" : "h-8 px-2.5",
        leading ? (size === "sm" ? "pl-7" : "pl-8") : undefined,
        trailing ? "pr-8" : undefined,
        !leading && !trailing && className,
      )}
      {...props}
    />
  );
  if (!leading && !trailing) return input;
  return (
    <div className={cn("relative flex items-center", className)}>
      {leading && (
        <span
          className={cn(
            "pointer-events-none absolute flex items-center text-muted [&_svg]:size-3.5",
            size === "sm" ? "left-2" : "left-2.5",
          )}
        >
          {leading}
        </span>
      )}
      {input}
      {trailing && <span className="absolute right-1.5 flex items-center text-muted">{trailing}</span>}
    </div>
  );
});

export interface SearchInputProps extends Omit<InputProps, "leading" | "trailing" | "onChange" | "value"> {
  value: string;
  onValueChange(value: string): void;
  /** Called when the clear button is pressed or Escape is hit on a non-empty field. */
  onClear?(): void;
}

/** Search field with icon, clear button and Escape-to-clear. */
export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
  { value, onValueChange, onClear, onKeyDown, placeholder = "Search…", className, ...props },
  ref,
) {
  const inner = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => inner.current as HTMLInputElement);
  const clear = () => {
    onValueChange("");
    onClear?.();
    inner.current?.focus();
  };
  return (
    <Input
      ref={inner}
      type="text"
      role="searchbox"
      autoComplete="off"
      spellCheck={false}
      value={value}
      placeholder={placeholder}
      onChange={(e) => onValueChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Escape" && value) {
          e.preventDefault();
          e.stopPropagation();
          clear();
        }
        onKeyDown?.(e);
      }}
      leading={<Search />}
      trailing={
        value ? (
          <button
            type="button"
            aria-label="Clear search"
            onClick={clear}
            className="focus-ring grid size-5 place-items-center rounded text-muted hover:bg-subtle hover:text-text [&_svg]:size-3.5"
          >
            <X />
          </button>
        ) : undefined
      }
      className={className}
      {...props}
    />
  );
});

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea({ className, ...props }, ref) {
  return (
    <textarea
      ref={ref}
      className={cn(fieldBase, "min-h-16 resize-y px-2.5 py-1.5 leading-relaxed", className)}
      {...props}
    />
  );
});

/** Small field label + optional hint, for forms. */
export function Field({
  label,
  hint,
  htmlFor,
  children,
  className,
}: {
  label: ReactNode;
  hint?: ReactNode;
  htmlFor?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <label htmlFor={htmlFor} className="text-xs font-medium text-text">
        {label}
      </label>
      {children}
      {hint && <p className="text-xs leading-snug text-muted">{hint}</p>}
    </div>
  );
}
