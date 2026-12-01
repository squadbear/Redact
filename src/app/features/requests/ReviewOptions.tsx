import { useState } from "react";
import { Button, Input } from "@/app/ui";
import type { CollectionView, IdentityChoice, RequestDraft, RequestMention } from "@/core/requests";
import type { LocalBridge } from "./bridge";

interface Props {
  bridge: LocalBridge;
  snapshot: RequestDraft;
  collection?: CollectionView;
  choices: NonNullable<RequestDraft["choices"]>;
  rememberLocations: boolean;
  busy: boolean;
  onRememberChange(value: boolean): void;
  onCollectionChange(collection?: CollectionView): void;
  onChoiceChange(id: string, choice?: IdentityChoice): void;
  withStatus(action: () => Promise<void>): Promise<void>;
}

export function ReviewOptions({
  bridge,
  snapshot,
  collection,
  choices,
  rememberLocations,
  busy,
  onRememberChange,
  onChoiceChange,
  onCollectionChange,
  withStatus,
}: Props) {
  const [name, setName] = useState(collection?.name ?? "");
  const [groups, setGroups] = useState<Array<{ id: string; name: string }>>();
  const details = new Map<string, RequestMention>();
  for (const part of [snapshot.question, ...snapshot.sources]) {
    for (const mention of part.mentions) if (!details.has(mention.entityId)) details.set(mention.entityId, mention);
  }
  return (
    <div className="grid gap-3">
      <details
        className="rounded-md border border-border px-3 py-2 text-sm"
        onToggle={(e) => {
          if (e.currentTarget.open && !groups) void withStatus(async () => setGroups(await bridge.json("collections")));
        }}
      >
        <summary className="cursor-pointer font-medium">
          Reuse placeholders across reviews{collection ? ` · ${collection.name}` : ""}
        </summary>
        <div className="mt-3 grid gap-3">
          <p className="text-xs text-muted">
            Choose a group when these documents need to share placeholders with another review.
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <label className="grid min-w-40 flex-1 gap-1" htmlFor="placeholder-group">
              Placeholder group
              <Input
                id="placeholder-group"
                list="local-groups"
                value={name}
                disabled={busy}
                placeholder="Choose a group or enter a new name"
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <datalist id="local-groups">
              {groups?.map((item) => (
                <option key={item.id} value={item.name} />
              ))}
            </datalist>
            <Button
              disabled={busy || !name.trim() || collection?.name === name.trim()}
              onClick={() =>
                void withStatus(async () => {
                  const next = await bridge.json<CollectionView>("collections", "POST", { name: name.trim() });
                  setName(next.name);
                  onCollectionChange(next);
                  setGroups((prev) =>
                    (prev ?? []).some((c) => c.id === next.id)
                      ? prev
                      : [...(prev ?? []), { id: next.id, name: next.name }],
                  );
                })
              }
            >
              Use group
            </Button>
            {collection && (
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setName("");
                  onCollectionChange();
                }}
              >
                Clear group
              </Button>
            )}
          </div>
          {collection && details.size > 0 && (
            <fieldset disabled={busy} className="grid gap-2">
              <legend className="mb-2 text-xs text-muted">Choose the details to remember in {collection.name}.</legend>
              {[...details.values()].map((mention) => {
                const choice = choices[mention.entityId];
                return (
                  <label key={mention.entityId} className="grid items-center gap-2 sm:grid-cols-2">
                    <span className="wrap-anywhere">
                      {mention.canonical}{" "}
                      <small className="text-muted">({mention.label.toLowerCase().replaceAll("_", " ")})</small>
                    </span>
                    <select
                      className="rounded-md border border-border bg-panel p-2"
                      value={typeof choice === "object" ? choice.reuse : (choice ?? "")}
                      onChange={(e) =>
                        onChoiceChange(
                          mention.entityId,
                          e.target.value === "new" ? "new" : e.target.value ? { reuse: e.target.value } : undefined,
                        )
                      }
                    >
                      <option value="">Use only in this review</option>
                      <option value="new">Remember as a distinct identity</option>
                      {collection.identities
                        .filter((i) => i.label === mention.label)
                        .map((i) => (
                          <option key={i.id} value={i.id}>
                            Same as {i.canonical} · {i.note || i.index}
                          </option>
                        ))}
                    </select>
                  </label>
                );
              })}
            </fieldset>
          )}
        </div>
      </details>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          disabled={busy}
          checked={rememberLocations}
          onChange={(e) => onRememberChange(e.target.checked)}
        />
        Remember file locations and review decisions for editing
      </label>
      {rememberLocations && (
        <p className="text-xs text-muted">
          For files added in the browser, select the originals again to reuse these edits.
        </p>
      )}
    </div>
  );
}
