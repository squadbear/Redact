// Right column: Entities | Review | Search.
import { FolderOpen } from "lucide-react";
import { formatCount } from "@/app/lib/format";
import { type SidePanel, useUi } from "@/app/state/ui";
import { Badge, EmptyState, Tabs, TabsContent, TabsList, TabsTrigger } from "@/app/ui";
import { useEntities } from "@/services";
import { EntitiesTab } from "../entities/EntitiesTab";
import { SearchTab } from "../search/SearchTab";
import { ReviewQueue, useReviewTotal } from "./ReviewQueue";

export { ReviewCounter } from "./ReviewCounter";
export { useReviewTotal } from "./ReviewQueue";

export function ReviewPanel() {
  const projectId = useUi((s) => s.projectId);
  const panel = useUi((s) => s.panel);
  const setPanel = useUi((s) => s.setPanel);
  const entities = useEntities(projectId);
  // Exact queue size: published by the Review tab while it is open, by ReviewCounter otherwise.
  const badge = useReviewTotal((s) => (projectId ? s.totals[projectId] : undefined));
  if (!projectId) {
    return (
      <EmptyState
        className="h-full"
        icon={<FolderOpen />}
        title="No project"
        description="Open or create a project to review its documents."
      />
    );
  }
  return (
    <Tabs
      value={panel}
      onValueChange={(v) => setPanel(v as SidePanel)}
      className="flex h-full min-h-0 flex-col"
      data-testid="review-panel"
    >
      <TabsList variant="line">
        <TabsTrigger value="entities">
          Entities{entities?.length ? <Badge className="ml-0.5">{formatCount(entities.length)}</Badge> : null}
        </TabsTrigger>
        <TabsTrigger value="review">
          Review
          {badge ? (
            <Badge variant="warn" className="ml-0.5">
              {formatCount(badge)}
            </Badge>
          ) : null}
        </TabsTrigger>
        <TabsTrigger value="search">Search</TabsTrigger>
      </TabsList>
      <TabsContent value="entities" className="min-h-0 flex-1">
        <EntitiesTab projectId={projectId} />
      </TabsContent>
      <TabsContent value="review" className="min-h-0 flex-1">
        <ReviewQueue projectId={projectId} />
      </TabsContent>
      <TabsContent value="search" className="min-h-0 flex-1">
        <SearchTab projectId={projectId} />
      </TabsContent>
    </Tabs>
  );
}
