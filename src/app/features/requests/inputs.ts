import { liveQuery } from "dexie";
import { errorMessage } from "@/app/lib/format";
import { markdownExtension } from "@/core/ingest/format";
import type { SourceReference } from "@/core/requests";
import { services } from "@/services";
import { db } from "@/services/db";
import { replaySourceReview } from "@/services/request-review";
import type { LocalBridge } from "./bridge";

export interface InputSource {
  id: string;
  name: string;
  file?: File;
}

export interface ReviewSource {
  id: string;
  name: string;
  isQuestion: boolean;
  docId?: string;
  manifest?: SourceReference;
  warnings: string[];
  error?: string;
}

/** Detection owns the mention rows until the pipeline marks the source ready. */
function waitUntilReviewed(docId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const subscription = liveQuery(() => db.documents.get(docId)).subscribe({
      next(doc) {
        if (doc?.status === "ready") {
          subscription.unsubscribe();
          resolve();
        } else if (!doc || doc.status === "error" || doc.status === "cancelled") {
          subscription.unsubscribe();
          reject(new Error(doc?.error ?? "The document could not be processed."));
        }
      },
      error: reject,
    });
  });
}

export async function importForReview(
  bridge: LocalBridge,
  projectId: string,
  input: InputSource,
  isQuestion = false,
  previous?: SourceReference,
): Promise<ReviewSource> {
  const source: ReviewSource = { id: input.id, name: input.name, isQuestion, warnings: [] };
  try {
    const file = input.file ?? (await bridge.source(input));
    // The file and its native extraction are shared by the viewer, detector and request renderer.
    const { accepted, rejected } = await services.addFiles(projectId, [file]);
    if (!accepted.length) throw new Error(rejected[0]?.reason ?? "This source could not be added.");
    source.docId = accepted[0];
    const doc = await db.documents.get(source.docId);
    if (!doc) throw new Error("This file is no longer in the review.");
    source.manifest = {
      id: input.id,
      format: doc.format === "txt" && markdownExtension(file.name) ? "md" : doc.format,
      sha256: doc.sha256,
    };
    if (previous) {
      if (previous.sha256 !== source.manifest.sha256) {
        source.warnings.push("This is a new version. Review its contents again.");
      } else if (previous.review) {
        await waitUntilReviewed(source.docId);
        const applied = await replaySourceReview(source.docId, previous.review);
        source.warnings.push(
          applied
            ? "Previous review decisions applied to this version."
            : "Review this version in the document viewer to update its saved decisions.",
        );
      }
    }
  } catch (error) {
    source.error = errorMessage(error);
  }
  return source;
}
