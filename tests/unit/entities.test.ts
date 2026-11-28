import "fake-indexeddb/auto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { liveQuery } from "dexie";
import { beforeAll, describe, expect, it } from "vitest";
import { makeSettings } from "../../src/core/pseudo/policy.ts";
import { inflectedForms } from "../../src/core/search.ts";
import { PII_LABELS, type PiiLabel } from "../../src/core/types.ts";
import type {
  DetectedSpan,
  EntityRecord,
  MentionRecord,
  ProjectRecord,
  ProjectSettings,
} from "../../src/services/contracts.ts";
import { PseudoanoDB } from "../../src/services/db.ts";
import { createEntityService, type EntityService, normalizeForm } from "../../src/services/entities.ts";

const OUT = resolve(import.meta.dirname, "../corpus/out");
// The generated corpus (`pnpm run corpus`) is not in the repository: every suite here reads it and skips when it is missing.
const hasCorpus = existsSync(resolve(OUT, "manifest.json"));
interface GtMention {
  entityId: string;
  label: PiiLabel;
  text: string;
  start: number;
  end: number;
}
interface Gt {
  id: string;
  plainText: string;
  mentions: GtMention[];
}
const gtCache = new Map<string, Gt>();
const gt = (id: string): Gt => {
  let g = gtCache.get(id);
  if (!g) {
    g = JSON.parse(readFileSync(resolve(OUT, "gt", id + ".json"), "utf8")) as Gt;
    gtCache.set(id, g);
  }
  return g;
};

const DOCS = [
  "ck-01-umowa-transportowa",
  "ck-04-korespondencja-email",
  "ck-07-odpowiedz-na-pozew",
  "ck-08-wyrok-z-uzasadnieniem",
];
const OFF: PiiLabel[] = ["DATE_TIME", "FINANCIAL_AMOUNT", "PERSON_ROLE_OR_TITLE"];

function settings(): ProjectSettings {
  return {
    detection: {
      enabledLabels: PII_LABELS.filter((l) => !OFF.includes(l)),
      rules: true,
      suppressNonPersonal: true,
      propagate: true,
      inflectionAware: true,
      flagSensitiveKeywords: true,
    },
    // These flows test realistic surrogates; a new collection defaults to "indexed" (services-project.test.ts).
    output: makeSettings({ mode: "pseudonym" }),
    pseudonymLocale: "pl",
  };
}

type Drop = (docId: string, m: GtMention, i: number) => boolean;

interface Fixture {
  db: PseudoanoDB;
  svc: EntityService;
  project: ProjectRecord;
}

async function makeProject(db: PseudoanoDB, name: string, secret = "s3cret-" + name): Promise<ProjectRecord> {
  const project: ProjectRecord = {
    id: "prj-" + name,
    name,
    createdAt: 1,
    updatedAt: 1,
    settings: settings(),
    secret,
    allowList: [],
  };
  await db.projects.put(project);
  return project;
}

async function addDocs(f: Fixture, docs: string[], drop: Drop = () => false): Promise<void> {
  for (const [i, id] of docs.entries()) {
    const g = gt(id);
    const docId = `${f.project.id}/${id}`;
    await f.db.documents.put({
      id: docId,
      projectId: f.project.id,
      name: id,
      format: "pdf",
      size: 1,
      sha256: id,
      addedAt: i,
      status: "ready",
    });
    await f.db.contents.put({ docId, text: g.plainText, segments: [] });
    const spans: DetectedSpan[] = g.mentions
      .filter((m, k) => !drop(id, m, k))
      .map((m) => ({ start: m.start, end: m.end, label: m.label, text: m.text, score: 0.95, source: "model" }));
    await f.svc.ingestDetections(f.project.id, docId, g.plainText, spans);
    await f.svc.propagateAfterDocument(f.project.id, docId);
  }
}

async function fixture(name: string, drop?: Drop): Promise<Fixture> {
  const db = new PseudoanoDB("test-entities-" + name + "-" + Math.random().toString(36).slice(2));
  const f: Fixture = { db, svc: createEntityService(db), project: await makeProject(db, name) };
  await addDocs(f, DOCS, drop);
  return f;
}

const docId = (f: Fixture, id: string): string => `${f.project.id}/${id}`;
const mentionsOf = (f: Fixture): Promise<MentionRecord[]> =>
  f.db.mentions.where("projectId").equals(f.project.id).toArray();
const entitiesOf = (f: Fixture): Promise<EntityRecord[]> =>
  f.db.entities.where("projectId").equals(f.project.id).toArray();
/** Our mention at the exact range of a GT mention. */
const at = (ms: MentionRecord[], f: Fixture, id: string, m: GtMention): MentionRecord | undefined =>
  ms.find((x) => x.docId === docId(f, id) && x.start === m.start && x.end === m.end);

/** The entity most of a GT entity's mentions were linked to, and the share of mentions linked to it. */
function majority(ms: MentionRecord[], f: Fixture, gtEntity: string): { entityId: string; share: number; n: number } {
  const counts = new Map<string, number>();
  let n = 0;
  for (const id of DOCS)
    for (const m of gt(id).mentions) {
      if (m.entityId !== gtEntity) continue;
      const x = at(ms, f, id, m);
      if (!x?.entityId) continue;
      n++;
      counts.set(x.entityId, (counts.get(x.entityId) ?? 0) + 1);
    }
  const [entityId, c] = [...counts].sort((a, b) => b[1] - a[1])[0];
  return { entityId, share: c / n, n };
}

describe.skipIf(!hasCorpus)("entity service — case-kowalski flow", () => {
  let f: Fixture;
  // hold out two mentions of Jan Kowalski in the judgment: propagation must find them
  const heldOut = (id: string, m: GtMention): boolean =>
    id === "ck-08-wyrok-z-uzasadnieniem" &&
    m.entityId === "P001" &&
    (m.text === "Janowi Kowalskiemu" || m.text === "Janie Kowalskim");
  beforeAll(async () => {
    f = await fixture("flow", heldOut);
  }, 60_000);

  it("creates sane entities and links inflected forms across documents", async () => {
    const ms = await mentionsOf(f);
    const ents = await entitiesOf(f);
    const gtPersons = new Set(
      DOCS.flatMap((id) =>
        gt(id)
          .mentions.filter((m) => m.label === "PERSON_NAME")
          .map((m) => m.entityId),
      ),
    );
    const persons = ents.filter((e) => e.label === "PERSON_NAME");
    expect(persons.length).toBeGreaterThanOrEqual(gtPersons.size);
    expect(persons.length).toBeLessThanOrEqual(gtPersons.size + 3);
    for (const p of ["P001", "P003", "P005", "P006", "P007"]) {
      const maj = majority(ms, f, p);
      expect(maj.share, p).toBeGreaterThanOrEqual(0.9);
    }
    // Piotr Nowak and Katarzyna Nowak share the surname but are different people
    expect(majority(ms, f, "P003").entityId).not.toBe(majority(ms, f, "P004").entityId);
    // stored state: ids are project-scoped, counts match
    const jan = ents.find((e) => e.id === majority(ms, f, "P001").entityId)!;
    expect(jan.id.startsWith(f.project.id + ":")).toBe(true);
    expect(jan.canonical).toBe("Jan Kowalski");
    expect(jan.docCount).toBe(4);
    expect(jan.mentionCount).toBe(ms.filter((m) => m.entityId === jan.id && m.status !== "rejected").length);
  });

  it("propagation recovers held-out inflected mentions and links them to the person", async () => {
    const ms = await mentionsOf(f);
    const jan = majority(ms, f, "P001").entityId;
    const g = gt("ck-08-wyrok-z-uzasadnieniem");
    const held = g.mentions.filter((m) => heldOut(g.id, m));
    expect(held.length).toBe(2);
    for (const m of held) {
      const x = at(ms, f, g.id, m);
      expect(x, m.text).toBeDefined();
      expect(x!.source).toBe("propagated");
      expect(x!.status).toBe("auto");
      expect(x!.entityId).toBe(jan);
    }
  });

  it("the same person gets the same pseudonym, inflected per mention", async () => {
    const ms = await mentionsOf(f);
    const janId = majority(ms, f, "P001").entityId;
    const jan = (await f.db.entities.get(janId))!;
    const forms = inflectedForms(jan.pseudonym);
    for (const id of ["ck-04-korespondencja-email", "ck-08-wyrok-z-uzasadnieniem"]) {
      const reps = await f.svc.computeReplacements(docId(f, id));
      const byMention = new Map(reps.map((r) => [r.mentionId, r]));
      for (const m of ms.filter((x) => x.docId === docId(f, id) && x.entityId === janId)) {
        const r = byMention.get(m.id);
        if (!r) continue; // inside a longer replaced region (e.g. the organization name)
        if (m.text === "Jan Kowalski") expect(r.replacement).toBe(jan.pseudonym);
        if (m.text === "Jana Kowalskiego") {
          expect(r.replacement).not.toBe(jan.pseudonym);
          expect(forms).toContain(r.replacement);
          expect(r.replacement.split(" ")[1]).toMatch(/ego$/);
        }
        expect(r.mode).toBe("pseudonym");
        expect(r.entityId).toBe(janId);
      }
    }
    // the surname is shared with the family member (Anna Kowalska)
    const anna = (await f.db.entities.get(majority(ms, f, "P002").entityId))!;
    expect(anna.pseudonym.split(" ")[1].slice(0, -1)).toBe(jan.pseudonym.split(" ")[1].slice(0, -1));
  });

  it("replacements are sorted, non-overlapping and follow mode overrides", async () => {
    const id = docId(f, "ck-08-wyrok-z-uzasadnieniem");
    const reps = await f.svc.computeReplacements(id);
    for (let i = 1; i < reps.length; i++) expect(reps[i].start).toBeGreaterThanOrEqual(reps[i - 1].end);
    const ms = await mentionsOf(f);
    const jan = (await f.db.entities.get(majority(ms, f, "P001").entityId))!;
    const indexed = await f.svc.computeReplacements(id, "indexed");
    expect(
      indexed.filter((r) => r.entityId === jan.id).every((r) => r.replacement === `[PERSON_NAME_${jan.index}]`),
    ).toBe(true);
    const redacted = await f.svc.computeReplacements(id, "redact");
    expect(redacted.every((r) => /^[█\s]+$/u.test(r.replacement))).toBe(true);
    // DATE_TIME is disabled: never replaced
    const text = gt("ck-08-wyrok-z-uzasadnieniem").plainText;
    const dates = gt("ck-08-wyrok-z-uzasadnieniem").mentions.filter((m) => m.label === "DATE_TIME");
    expect(dates.length).toBeGreaterThan(0);
    for (const d of dates)
      expect(reps.some((r) => r.start <= d.start && r.end >= d.end && text.slice(r.start, r.end) === d.text)).toBe(
        false,
      );
  });

  it("document stats are kept up to date", async () => {
    const doc = (await f.db.documents.get(docId(f, "ck-08-wyrok-z-uzasadnieniem")))!;
    const ms = (await mentionsOf(f)).filter(
      (m) => m.docId === doc.id && (m.status === "auto" || m.status === "accepted"),
    );
    expect(doc.stats?.mentions).toBe(ms.length);
    expect(doc.stats?.byLabel.PERSON_NAME).toBe(ms.filter((m) => m.label === "PERSON_NAME").length);
  });
});

describe.skipIf(!hasCorpus)("entity service — review operations", () => {
  let f: Fixture;
  beforeAll(async () => {
    f = await fixture("review");
  }, 60_000);

  it("merge keeps the target pseudonym; split and assign move single mentions", async () => {
    let ms = await mentionsOf(f);
    const piotr = majority(ms, f, "P003").entityId,
      zareba = majority(ms, f, "P006").entityId;
    const before = (await f.db.entities.get(piotr))!;
    await f.svc.mergeEntities(piotr, [zareba]);
    ms = await mentionsOf(f);
    expect(await f.db.entities.get(zareba)).toBeUndefined();
    const merged = (await f.db.entities.get(piotr))!;
    expect(merged.pseudonym).toBe(before.pseudonym);
    expect(ms.filter((m) => m.entityId === zareba)).toHaveLength(0);
    const zMention = ms.find((m) => m.text === "Grzegorz Zaręba" && m.entityId === piotr)!;
    expect(zMention.linkReason).toBe("manual");
    expect(merged.mentionCount).toBe(
      before.mentionCount + ms.filter((m) => m.entityId === piotr && /Zaręb|Grzegorz/.test(m.text)).length,
    );

    const newId = await f.svc.splitMention(zMention.id);
    expect(newId).not.toBe(piotr);
    const split = (await f.db.entities.get(newId))!;
    expect(split.mentionCount).toBe(1);
    expect(split.pseudonym).not.toBe(merged.pseudonym);
    expect((await f.db.mentions.get(zMention.id))!.entityId).toBe(newId);

    await f.svc.assignMention(zMention.id, piotr);
    expect((await f.db.mentions.get(zMention.id))!.entityId).toBe(piotr);
    expect(await f.db.entities.get(newId)).toBeUndefined();
  });

  it("reject everywhere rejects every occurrence, allow-lists the form and keeps it out", async () => {
    let ms = await mentionsOf(f);
    const alfa = ms.find((m) => m.text === "Alfa Logistics sp. z o.o." && m.status !== "rejected")!;
    const key = normalizeForm(alfa.text);
    const expected = ms.filter((m) => m.status !== "rejected" && normalizeForm(m.text) === key).length;
    expect(expected).toBeGreaterThan(3);
    const n = await f.svc.rejectEverywhere(alfa.id);
    expect(n).toBe(expected);
    ms = await mentionsOf(f);
    expect(ms.filter((m) => normalizeForm(m.text) === key).every((m) => m.status === "rejected")).toBe(true);
    expect((await f.db.projects.get(f.project.id))!.allowList).toContain(key);
    // re-detection and propagation do not bring it back
    const id = docId(f, "ck-08-wyrok-z-uzasadnieniem");
    const text = gt("ck-08-wyrok-z-uzasadnieniem").plainText;
    const i = text.indexOf("Alfa Logistics sp. z o.o.");
    const again = await f.svc.ingestDetections(f.project.id, id, text, [
      {
        start: i,
        end: i + 25,
        label: "ORGANIZATION_NAME",
        text: "Alfa Logistics sp. z o.o.",
        score: 0.99,
        source: "model",
      },
    ]);
    expect(again.mentions).toBe(0);
    await f.svc.propagateAfterDocument(f.project.id, id);
    expect((await mentionsOf(f)).filter((m) => normalizeForm(m.text) === key && m.status !== "rejected")).toHaveLength(
      0,
    );
    // accepting one again restores it (and its entity link)
    await f.svc.setMentionStatus(alfa.id, "accepted");
    const back = (await f.db.mentions.get(alfa.id))!;
    expect(back.status).toBe("accepted");
    expect(await f.db.entities.get(back.entityId!)).toBeDefined();
  });

  it("marking text creates accepted mentions, links them and removes the form from the allow-list", async () => {
    const id = docId(f, "ck-01-umowa-transportowa");
    const text = gt("ck-01-umowa-transportowa").plainText;
    const ms = await mentionsOf(f);
    const jan = majority(ms, f, "P001").entityId;
    const word = "Przewoźnika";
    const s = text.indexOf(word);
    expect(text[s - 1]).toBe(" ");
    const m = await f.svc.markText({
      docId: id,
      start: s - 1,
      end: s + word.length,
      label: "PERSON_NAME",
      entityId: jan,
    });
    expect(m.text).toBe(word); // trimmed to the word
    expect(m.status).toBe("accepted");
    expect(m.source).toBe("manual");
    expect(m.entityId).toBe(jan);
    await expect(
      f.svc.markText({ docId: id, start: text.length - 1, end: text.length + 10, label: "PERSON_NAME" }),
    ).rejects.toThrow(/outside/);
    // label change re-resolves
    await f.svc.setMentionLabel(m.id, "ORGANIZATION_NAME");
    const relabeled = (await f.db.mentions.get(m.id))!;
    expect(relabeled.label).toBe("ORGANIZATION_NAME");
    expect(relabeled.entityId).not.toBe(jan);
    // a rejected-everywhere form that the user marks again leaves the allow-list
    const alfaKey = normalizeForm("Alfa Logistics");
    const p0 = (await f.db.projects.get(f.project.id))!;
    if (!p0.allowList.includes(alfaKey))
      await f.db.projects.update(f.project.id, { allowList: [...p0.allowList, alfaKey] });
    const a = text.indexOf("Alfa Logistics");
    await f.svc.markMany([{ docId: id, start: a, end: a + 14, label: "ORGANIZATION_NAME", source: "search" }]);
    expect((await f.db.projects.get(f.project.id))!.allowList).not.toContain(alfaKey);
  });

  it("pseudonyms: lock, uniqueness, real-data check, unlock", async () => {
    const ms = await mentionsOf(f);
    const tomasz = majority(ms, f, "P005").entityId,
      anna = majority(ms, f, "P002").entityId;
    const original = (await f.db.entities.get(tomasz))!.pseudonym;
    await f.svc.setPseudonym(tomasz, "Roman Wilczek");
    const locked = (await f.db.entities.get(tomasz))!;
    expect(locked.pseudonym).toBe("Roman Wilczek");
    expect(locked.pseudonymLocked).toBe(true);
    const reps = await f.svc.computeReplacements(docId(f, "ck-08-wyrok-z-uzasadnieniem"));
    const tReps = reps.filter((r) => r.entityId === tomasz).map((r) => r.replacement);
    expect(tReps).toContain("Romana Wilczka"); // "Tomasza Wójcika" in genitive
    await expect(f.svc.setPseudonym(anna, "roman wilczek")).rejects.toThrow(/already the pseudonym/);
    await expect(f.svc.setPseudonym(anna, "Piotr Nowak")).rejects.toThrow(/real data/);
    await expect(f.svc.setPseudonym(anna, "  ")).rejects.toThrow(/empty/);
    await f.svc.setPseudonym(tomasz, null);
    const unlocked = (await f.db.entities.get(tomasz))!;
    expect(unlocked.pseudonymLocked).toBeUndefined();
    expect(unlocked.pseudonym).toBe(original);
  });

  it("ignored entities keep their original text", async () => {
    const ms = await mentionsOf(f);
    const ewa = majority(ms, f, "P009").entityId;
    const id = docId(f, "ck-08-wyrok-z-uzasadnieniem");
    expect((await f.svc.computeReplacements(id)).some((r) => r.entityId === ewa)).toBe(true);
    await f.svc.setEntityIgnored(ewa, true);
    expect((await f.svc.computeReplacements(id)).some((r) => r.entityId === ewa)).toBe(false);
    await f.svc.setEntityIgnored(ewa, false);
    expect((await f.svc.computeReplacements(id)).some((r) => r.entityId === ewa)).toBe(true);
  });

  it("search and find more", async () => {
    const hits = await f.svc.search(f.project.id, {
      query: "Kowalski",
      mode: "inflected",
      caseSensitive: false,
      wholeWord: true,
      excludeMarked: false,
    });
    expect(hits.length).toBeGreaterThan(5);
    expect(hits.every((h) => h.text.length > 0 && h.before.length <= 40 && h.after.length <= 40)).toBe(true);
    expect(hits.some((h) => h.overlaps.length > 0)).toBe(true);
    const unmarked = await f.svc.search(f.project.id, {
      query: "Kowalski",
      mode: "inflected",
      caseSensitive: false,
      wholeWord: true,
    });
    expect(unmarked.length).toBeLessThan(hits.length);
    await expect(
      f.svc.search(f.project.id, { query: "(a+)+", mode: "regex", caseSensitive: false, wholeWord: false }),
    ).rejects.toThrow(/repeats a group/);
    // find more: unmarked case forms of Jan Kowalski (e.g. "Janie" is not generated; first names alone are not searched)
    const ms = await mentionsOf(f);
    const jan = majority(ms, f, "P001").entityId;
    const id = docId(f, "ck-04-korespondencja-email");
    const target = ms.find((m) => m.docId === id && m.entityId === jan && m.text === "Kowalskiego")!;
    await f.db.mentions.delete(target.id); // simulate a miss
    const more = await f.svc.findMore(jan);
    expect(more.some((h) => h.docId === id && h.start === target.start && h.end === target.end)).toBe(true);
    const ids = await f.svc.markMany(
      more
        .filter((h) => h.docId === id && h.start === target.start)
        .map((h) => ({
          docId: h.docId,
          start: h.start,
          end: h.end,
          label: "PERSON_NAME" as const,
          entityId: jan,
          source: "search" as const,
        })),
    );
    expect(ids).toHaveLength(1);
    expect((await f.db.mentions.get(ids[0]))!.entityId).toBe(jan);
  });
});

describe.skipIf(!hasCorpus)("entity service — persistence and key file", () => {
  it("state survives a restart and a lost resolver record", async () => {
    const f = await fixture("persist");
    const ms = await mentionsOf(f);
    const tomasz = majority(ms, f, "P005").entityId;
    await f.svc.setPseudonym(tomasz, "Roman Wilczek");
    const id = docId(f, "ck-08-wyrok-z-uzasadnieniem");
    const reps = await f.svc.computeReplacements(id);
    // restart: a new service instance on the same database
    const svc2 = createEntityService(f.db);
    expect(await svc2.computeReplacements(id)).toEqual(reps);
    // the resolver record is lost (e.g. closed inside the save debounce): rebuilt from the stored mentions
    await f.db.resolvers.delete(f.project.id);
    const svc3 = createEntityService(f.db);
    const rebuilt = await svc3.computeReplacements(id);
    const ents = await entitiesOf(f);
    expect(ents.find((e) => e.pseudonymLocked)?.pseudonym).toBe("Roman Wilczek");
    expect(rebuilt.map((r) => r.replacement)).toEqual(reps.map((r) => r.replacement));
  }, 60_000);

  it("key data round-trip: export → new project import → same pseudonyms", async () => {
    const f = await fixture("key-src");
    const ms = await mentionsOf(f);
    await f.svc.setPseudonym(majority(ms, f, "P005").entityId, "Roman Wilczek");
    const key = await f.svc.exportKeyData(f.project.id);
    expect(key.version).toBe(1);
    expect(key.secret).toBe(f.project.secret);
    expect(key.entities.length).toBe((await entitiesOf(f)).length);
    const jan = key.entities.find((e) => e.canonical === "Jan Kowalski")!;
    const janMaps = key.mappings.filter((m) => m.entityId === jan.id);
    expect(janMaps.find((m) => m.original === "Jan Kowalski")!.replacement).toBe(jan.pseudonym);
    expect(janMaps.find((m) => m.original === "Jan Kowalski")!.documents).toBeGreaterThanOrEqual(3);
    expect(janMaps.find((m) => m.original === "Jana Kowalskiego")!.replacement).not.toBe(jan.pseudonym);
    expect(JSON.parse(JSON.stringify(key))).toEqual(key); // serializable

    // a new project with a different secret imports the key, then gets the documents in a different order
    const g: Fixture = { db: f.db, svc: f.svc, project: await makeProject(f.db, "key-dst", "another-secret") };
    expect((await g.svc.importKeyData(g.project.id, key)).entities).toBe(key.entities.length);
    expect((await g.db.projects.get(g.project.id))!.secret).toBe(key.secret); // empty project adopts the secret
    await addDocs(g, [...DOCS].reverse());
    const src = new Map((await entitiesOf(f)).map((e) => [`${e.label}|${e.canonical}`, e.pseudonym]));
    const dst = await entitiesOf(g);
    let same = 0,
      compared = 0;
    for (const e of dst) {
      const p = src.get(`${e.label}|${e.canonical}`);
      if (p === undefined) continue;
      compared++;
      if (p === e.pseudonym) same++;
    }
    expect(compared).toBeGreaterThan(20);
    expect(same).toBe(compared);
    expect(dst.find((e) => e.canonical === "Tomasz Wójcik")!.pseudonym).toBe("Roman Wilczek");
    await expect(g.svc.importKeyData(g.project.id, { version: 2 } as never)).rejects.toThrow(
      /not a key file exported by this app/,
    );
  }, 60_000);

  it("removing a document drops its mentions and orphaned entities", async () => {
    const f = await fixture("remove");
    const id = docId(f, "ck-07-odpowiedz-na-pozew");
    const onlyHere = (await entitiesOf(f)).filter(
      (e) => e.docCount === 1 && e.canonical.startsWith("Andrzej Kamiński"),
    );
    await f.svc.removeDocumentFromProject(f.project.id, id);
    expect(await f.db.mentions.where("docId").equals(id).count()).toBe(0);
    const left = await entitiesOf(f);
    for (const e of onlyHere) expect(left.find((x) => x.id === e.id)?.docCount ?? 1).toBeGreaterThanOrEqual(1);
    const jan = left.find((e) => e.canonical === "Jan Kowalski")!;
    expect(jan.docCount).toBe(3);
  }, 60_000);
});

describe.skipIf(!hasCorpus)("entity service — integration details", () => {
  it("works inside a Dexie liveQuery (useReplacements), including a cold load that rebuilds and writes", async () => {
    const f = await fixture("livequery");
    const id = docId(f, "ck-08-wyrok-z-uzasadnieniem");
    await f.svc.flushAll();
    await f.db.resolvers.delete(f.project.id);
    const svc = createEntityService(f.db);
    const counts: number[] = [];
    const errors: unknown[] = [];
    const sub = liveQuery(async () => {
      await Promise.all([
        f.db.mentions.where("docId").equals(id).primaryKeys(),
        f.db.entities.where("projectId").equals(f.project.id).primaryKeys(),
      ]);
      return svc.computeReplacements(id);
    }).subscribe({ next: (r) => counts.push(r.length), error: (e) => errors.push(e) });
    const until = async (ok: () => boolean): Promise<void> => {
      for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
    };
    await until(() => counts.length > 0 || errors.length > 0);
    const m = (await f.db.mentions.where("docId").equals(id).toArray()).find(
      (x) => x.label === "EMAIL_ADDRESS" && x.status === "auto",
    )!;
    await svc.setMentionStatus(m.id, "rejected");
    await until(() => counts.length > 1 || errors.length > 0);
    sub.unsubscribe();
    expect(errors).toEqual([]);
    expect(counts.at(-1)).toBe(counts[0] - 1);
  }, 60_000);

  it("a rebuild drops orphaned mentions and keeps rejected mentions pointing at their entity", async () => {
    const f = await fixture("orphans");
    const ms = await mentionsOf(f);
    const jan = majority(ms, f, "P001").entityId;
    const rej = ms.find(
      (m) => m.entityId === jan && m.text === "Jan Kowalski" && m.docId === docId(f, "ck-08-wyrok-z-uzasadnieniem"),
    )!;
    await f.svc.setMentionStatus(rej.id, "rejected");
    // a document disappears without removeDocumentFromProject, and the resolver record is lost
    const gone = docId(f, "ck-07-odpowiedz-na-pozew");
    await f.db.documents.delete(gone);
    await f.db.resolvers.delete(f.project.id);
    const svc = createEntityService(f.db);
    await svc.computeReplacements(docId(f, "ck-01-umowa-transportowa"));
    expect(await f.db.mentions.where("docId").equals(gone).count()).toBe(0);
    const janNow = (await entitiesOf(f)).find((e) => e.canonical === "Jan Kowalski")!;
    expect((await f.db.mentions.get(rej.id))!.entityId).toBe(janNow.id);
    await svc.setMentionStatus(rej.id, "accepted");
    expect((await f.db.mentions.get(rej.id))!.entityId).toBe(janNow.id);
    // the record is consistent again: a further restart does not rebuild (same entity ids)
    const before = (await entitiesOf(f)).map((e) => e.id).sort();
    await createEntityService(f.db).computeReplacements(docId(f, "ck-01-umowa-transportowa"));
    expect((await entitiesOf(f)).map((e) => e.id).sort()).toEqual(before);
  }, 60_000);
});
