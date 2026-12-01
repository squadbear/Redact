// Adding files: services.addFiles + user feedback (toasts) + follow-up warnings once ingest has page counts.

import { errorMessage, plural } from "@/app/lib/format";
import { isIncognito } from "@/app/lib/incognito";
import { useUi } from "@/app/state/ui";
import { toast } from "@/app/ui";
import { services } from "@/services";

export const ACCEPT = [
  ".pdf,.docx,.txt,.text,.md,.markdown",
  "application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown",
].join(",");

/** Doc ids added in this page session whose post-ingest checks (page count, OCR) haven't run yet. */
export const pendingIngestChecks = new Set<string>();

export async function addFilesWithFeedback(files: File[]): Promise<string[]> {
  if (!files.length) return [];
  const projectId = useUi.getState().projectId;
  if (!projectId) {
    if (isIncognito()) toast.error("The session is still starting", { description: "Try again in a moment." });
    else toast.error("No collection selected", { description: "Create or pick a collection first." });
    return [];
  }
  try {
    const { accepted, rejected } = await services.addFiles(projectId, files);
    for (const id of accepted) pendingIngestChecks.add(id);
    if (accepted.length) {
      toast.success(`Added ${plural(accepted.length, "document")}`, {
        description: "Processing runs locally in the background.",
      });
      if (!useUi.getState().docId) useUi.getState().setDoc(accepted[0]);
    }
    if (rejected.length) {
      const shown = rejected
        .slice(0, 4)
        .map((r) => `${r.name}: ${r.reason}`)
        .join("\n");
      const more = rejected.length > 4 ? `\n…and ${rejected.length - 4} more` : "";
      toast.warning(`${plural(rejected.length, "file")} skipped`, {
        description: <span className="whitespace-pre-line">{shown + more}</span>,
        duration: 10_000,
      });
    }
    return accepted;
  } catch (err) {
    toast.error("Couldn't add the files", { description: errorMessage(err) });
    return [];
  }
}

/** Opens the native file picker (multiple PDF, DOCX, text and Markdown files) and adds the chosen files. */
export function openFilePicker(): void {
  chooseFiles((files) => void addFilesWithFeedback(files));
}

export function chooseFiles(onFiles: (files: File[]) => void): void {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  input.accept = ACCEPT;
  input.style.display = "none";
  input.addEventListener(
    "change",
    () => {
      const files = Array.from(input.files ?? []);
      input.remove();
      onFiles(files);
    },
    { once: true },
  );
  input.addEventListener("cancel", () => input.remove(), { once: true });
  document.body.appendChild(input);
  input.click();
}
