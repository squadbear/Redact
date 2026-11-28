import { MODE_NAME } from "@/app/features/settings/output-preview";
import { useUi } from "@/app/state/ui";
import { useProject } from "@/services";
import { Credits, Dropzone, DropzoneCaption } from "./Onboarding";

/** Empty incognito session: drop a file, download the redacted copy, nothing is kept. */
export function IncognitoOnboarding() {
  const project = useProject(useUi((s) => s.projectId));
  const mode = project?.settings.output.mode ?? "redact";
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col justify-center gap-6 px-6 py-8">
        <header className="flex flex-col gap-2">
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-balance">Quick redact</h1>
          <p className="text-[14px] leading-relaxed text-muted text-pretty">
            Drop a PDF, Word, text or Markdown file and download the redacted copy. Closing this tab discards
            everything.
          </p>
        </header>

        <div className="flex flex-col gap-2.5">
          <Dropzone title="Drop the file to redact" />
          <DropzoneCaption>
            Output: <span className="font-medium text-text">{MODE_NAME[mode]}</span>
            <button
              type="button"
              onClick={() => useUi.getState().openSettings("output")}
              className="focus-ring rounded font-medium text-accent underline-offset-2 hover:underline"
            >
              Change
            </button>
          </DropzoneCaption>
        </div>

        <Credits />
      </div>
    </div>
  );
}
