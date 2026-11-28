import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/app/ui";
import { BRAND, BUILD, LICENSES_URL, MODEL_CREDIT } from "@/config/brand";
import { SettingCard, SettingRow, SettingsSection } from "./parts";

/** Who made the app and the model, where this build's source is, and the licences of everything in it. */
export function AboutSection() {
  const version = [BUILD.version && `Version ${BUILD.version}`, BUILD.commit && `build ${BUILD.commit}`]
    .filter(Boolean)
    .join(" · ");
  return (
    <SettingsSection
      title={BRAND.name}
      description={
        <>
          Open source by <TextLink href={BRAND.ownerUrl}>{BRAND.owner}</TextLink>
          {version && ` · ${version}`}
        </>
      }
    >
      <SettingCard>
        <SettingRow
          title="Detection model"
          description={
            <>
              <span className="font-mono text-[11px]">{MODEL_CREDIT.id}</span> by{" "}
              <TextLink href={MODEL_CREDIT.authorUrl}>{MODEL_CREDIT.author}</TextLink> · {MODEL_CREDIT.license}
            </>
          }
          control={<LinkButton href={MODEL_CREDIT.url}>Model card</LinkButton>}
        />
        <SettingRow
          title="Source code"
          description={
            BUILD.sourceUrl ? "The source of this build." : "This build does not say where its source is published."
          }
          control={BUILD.sourceUrl ? <LinkButton href={BUILD.sourceRefUrl}>Repository</LinkButton> : null}
        />
        <SettingRow
          title="Licences"
          description="App code: Apache-2.0. PDF engine: PDFium (BSD-3-Clause, Apache-2.0) via @embedpdf/pdfium (MIT). Font: Liberation Sans (SIL OFL 1.1). Model: Apache-2.0."
          control={<LinkButton href={LICENSES_URL}>All licences</LinkButton>}
        />
      </SettingCard>
    </SettingsSection>
  );
}

function LinkButton({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Button asChild size="sm" variant="secondary">
      <a href={href} target="_blank" rel="noreferrer noopener">
        {children} <ExternalLink />
      </a>
    </Button>
  );
}

function TextLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className="focus-ring rounded font-medium text-text underline-offset-2 hover:underline"
    >
      {children}
    </a>
  );
}
