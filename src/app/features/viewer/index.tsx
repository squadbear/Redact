// Center column: the document viewer for ui.docId.
import { FileSearch } from "lucide-react";
import { useUi } from "@/app/state/ui";
import { EmptyState, Spinner } from "@/app/ui";
import { useDocument } from "@/services";
import { DocumentViewer } from "./DocumentViewer";

export function ViewerPane() {
  const docId = useUi((s) => s.docId);
  const doc = useDocument(docId);
  if (!docId) {
    return (
      <EmptyState
        className="h-full"
        icon={<FileSearch />}
        title="No document open"
        description="Pick a document from the list to review what was detected, mark more text and preview the output."
      />
    );
  }
  // useLiveQuery may still hold the previous document for a moment after switching.
  if (!doc || doc.id !== docId)
    return (
      <div className="grid h-full place-items-center">
        <Spinner />
      </div>
    );
  // Keyed by document: switching documents tears down pdf.js, bitmaps and page caches of the previous one.
  return <DocumentViewer key={doc.id} doc={doc} />;
}
