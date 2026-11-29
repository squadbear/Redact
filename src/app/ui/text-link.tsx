import type { ReactNode } from "react";
import { BRAND } from "@/config/brand";

export function TextLink({ href, children }: { href: string; children: ReactNode }) {
  const publicReferral = href === BRAND.ownerUrl && location.origin === "https://redact.squadbear.com";
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener"
      referrerPolicy={publicReferral ? "strict-origin" : "no-referrer"}
      className="focus-ring rounded font-medium text-text underline-offset-2 hover:underline"
    >
      {children}
    </a>
  );
}
