import { MODE_NAME } from "@/app/features/settings/output-preview";
import { useUi } from "@/app/state/ui";
import { useProject } from "@/services";
import { Credits, Dropzone, DropzoneCaption, StartScreen } from "./Onboarding";

/** Empty incognito session: drop a file, download the redacted copy, nothing is kept. */
export function IncognitoOnboarding() {
  const project = useProject(useUi((s) => s.projectId));
  const mode = project?.settings.output.mode ?? "redact";
  return (
    <StartScreen
      title="Quick redact"
      description="Drop a PDF, Word, text or Markdown file and download the redacted copy. Closing this tab discards everything."
      footer={<Credits />}
    >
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
    </StartScreen>
  );
}
