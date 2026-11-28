import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// Teach tailwind-merge our custom utilities so e.g. `focus-ring` and `tnum` are not treated as unknown conflicts.
const twMerge = extendTailwindMerge<"focus-ring" | "font-variant-numeric-tnum">({
  extend: {
    classGroups: {
      "focus-ring": ["focus-ring"],
      "font-variant-numeric-tnum": ["tnum"],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
