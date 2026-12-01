import { useEffect, useState } from "react";
import { errorMessage, plural } from "@/app/lib/format";
import { Button, ConfirmDialog, Input, Textarea } from "@/app/ui";
import type { CollectionView, Identity } from "@/core/requests";
import type { LocalBridge } from "./bridge";

export function RememberedIdentities({ bridge }: { bridge: LocalBridge }) {
  const [collections, setCollections] = useState<Array<{ id: string; name: string; requestCount: number }>>([]);
  const [selected, setSelected] = useState<CollectionView>();
  const [editing, setEditing] = useState<Identity>();
  const [preferred, setPreferred] = useState("");
  const [variants, setVariants] = useState("");
  const [note, setNote] = useState("");
  const [forget, setForget] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useEffect(() => {
    bridge.json<typeof collections>("collections").then(setCollections, (err) => setError(errorMessage(err)));
  }, [bridge]);
  async function run(action: () => Promise<void>) {
    setError("");
    setMessage("");
    setBusy(true);
    try {
      await action();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="mx-auto grid max-w-3xl gap-4">
      <h1 className="text-2xl font-semibold tracking-tight">Saved names</h1>
      <label htmlFor="remembered-collection" className="grid gap-1 text-sm font-medium">
        Placeholder group
        <select
          id="remembered-collection"
          aria-label="Placeholder group"
          disabled={busy}
          className="rounded-md border border-border bg-panel p-2"
          value={selected?.id ?? ""}
          onChange={(e) => {
            const id = e.target.value;
            setEditing(undefined);
            setSelected(undefined);
            if (id)
              void run(async () =>
                setSelected(await bridge.json<CollectionView>(`collections/${encodeURIComponent(id)}`)),
              );
          }}
        >
          <option value="">Choose a group</option>
          {collections.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      {!!selected && (
        <>
          {selected.identities.length ? (
            <ul className="divide-y divide-border rounded-lg border border-border bg-panel">
              {selected.identities.map((identity) => (
                <li key={identity.id} className="flex flex-wrap items-center gap-2 p-3 text-sm">
                  <strong className="min-w-24 flex-1 wrap-anywhere">
                    {identity.canonical}
                    {identity.note && <small className="block font-normal text-muted">{identity.note}</small>}
                  </strong>
                  <code className="text-xs text-muted">
                    [{identity.label}_{identity.index}]
                  </code>
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      setEditing(identity);
                      setPreferred(identity.canonical);
                      setVariants(identity.variants.join("\n"));
                      setNote(identity.note ?? "");
                      setMessage("");
                    }}
                  >
                    Edit
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">This collection has no remembered identities yet.</p>
          )}
          {editing && (
            <div className="grid gap-3 rounded-lg border border-border p-4">
              <label className="grid gap-1 text-sm" htmlFor="preferred-name">
                Preferred spelling
                <Input id="preferred-name" value={preferred} onChange={(e) => setPreferred(e.target.value)} />
              </label>
              <label className="grid gap-1 text-sm" htmlFor="spelling-variants">
                Variants (one per line)
                <Textarea id="spelling-variants" value={variants} onChange={(e) => setVariants(e.target.value)} />
              </label>
              <label className="grid gap-1 text-sm" htmlFor="identity-note">
                Private note
                <Input id="identity-note" value={note} onChange={(e) => setNote(e.target.value)} />
              </label>
              <Button
                className="justify-self-start"
                variant="primary"
                disabled={busy || !preferred.trim()}
                onClick={() =>
                  void run(async () => {
                    setSelected(
                      await bridge.json<CollectionView>(
                        `collections/${encodeURIComponent(selected.id)}/identities/${encodeURIComponent(editing.id)}`,
                        "PATCH",
                        {
                          canonical: preferred.trim(),
                          note: note.trim(),
                          variants: variants
                            .split("\n")
                            .map((s) => s.trim())
                            .filter(Boolean),
                          revision: selected.revision,
                        },
                      ),
                    );
                    setEditing(undefined);
                    setMessage("Saved for future requests.");
                  })
                }
              >
                Save spelling
              </Button>
            </div>
          )}
          <Button className="justify-self-start" variant="ghost" disabled={busy} onClick={() => setForget(true)}>
            Forget group
          </Button>
          <ConfirmDialog
            open={forget}
            onOpenChange={setForget}
            title="Forget this group?"
            description={`This deletes the group’s saved names and all its saved reviews, including their approved text and private mappings. It currently contains ${plural(collections.find((c) => c.id === selected.id)?.requestCount ?? 0, "review")} and ${plural(selected.identities.length, "remembered identity", "remembered identities")}.`}
            confirmLabel="Forget group"
            destructive
            onConfirm={() =>
              void run(async () => {
                await bridge.json(`collections/${encodeURIComponent(selected.id)}`, "DELETE");
                setCollections((current) => current.filter((c) => c.id !== selected.id));
                setSelected(undefined);
                setEditing(undefined);
              })
            }
          />
        </>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
    </section>
  );
}
