// Keeps the review count (useReviewTotal) current while the Review tab is closed, so the tab badge and the top-bar
// panel toggle can show that something needs a decision even when the right panel is hidden. One instance, mounted by
// the app shell; it stops reading mentions while a Review tab is open (that tab publishes the live count itself).
import { useEffect } from "react";
import { useUi } from "@/app/state/ui";
import { useDocuments, useEntities, useProjectMentions } from "@/services";
import { countReviewQueue } from "./model";
import { useDismissed, useReviewTotal } from "./ReviewQueue";

export function ReviewCounter() {
  const projectId = useUi((s) => s.projectId);
  const queueOpen = useReviewTotal((s) => (projectId ? (s.open[projectId] ?? 0) > 0 : false));
  const pid = queueOpen ? undefined : projectId;
  const mentions = useProjectMentions(pid);
  const entities = useEntities(pid);
  const docs = useDocuments(pid);
  const dismissed = useDismissed((s) => s.keys);
  const publish = useReviewTotal((s) => s.set);

  useEffect(() => {
    if (!pid || !mentions || !entities || !docs) return;
    // Live queries keep their previous result for a moment after the project changes: never publish another project's rows.
    if (mentions[0]?.projectId !== undefined && mentions[0].projectId !== pid) return;
    if (docs[0] && docs[0].projectId !== pid) return;
    if (entities[0] && entities[0].projectId !== pid) return;
    publish(pid, countReviewQueue(mentions, entities, docs, { dismissed }));
  }, [pid, mentions, entities, docs, dismissed, publish]);

  return null;
}
