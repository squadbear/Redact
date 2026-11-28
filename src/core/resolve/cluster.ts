// Incremental entity resolution (coreference across a PROJECT = a collection of documents).
//
//   const r = new EntityResolver();
//   r.addMentions(docMentions);           // as documents finish detection; returns one MentionLink per mention
//   r.merge("E3", ["E7"]); r.split("E3", ["m12", "m13"]);   // user actions
//   r.entities();                          // ResolvedEntity[] with stable ids ("E1", "E2"...) and per-label index
//
// Rules (each link carries a reason + confidence for UI explainability):
//  - Everything except people: canonical key per bucket (normalize.ts): IDs → canonical value (one bucket for all
//    ID labels), orgs → legal-form/quote/case-insensitive core (+ stemmed fallback for inflected names), addresses →
//    street + house number with postal/city compatibility, dates → ISO date, amounts → value (+currency check).
//  - People: morphological readings (person.ts). Each entity keeps identity HYPOTHESES (first, last, gender) that
//    are narrowed by every linked mention. Full names link on (first, last, gender); initials ("J. Kowalski",
//    "Jan K.") and single names ("Kowalskiego", "Pan Nowak", "Janie") link to a UNIQUE compatible entity in the
//    same document first, then in the project; ambiguous → a separate entity flagged needsReview.
//  - Within a document, full names are processed before partial ones, so partial forms can attach to them.
//  - Ids are never renumbered: entities are only ever appended; merges leave a tombstone alias.
//
// Pure TS, no DOM; ~50k mentions resolve in well under a second (per-text caches for parsing and keys).

import type { PiiLabel } from "../types.ts";
import { CASES } from "./lexicon-pl.ts";
import type { DeclClass, Gender } from "./morph-pl.ts";
import { adjFeminine, foldKey, inflect, paradigm, surnameClassOf, titleCase } from "./morph-pl.ts";
import { type AddressParts, addressParts, bucketOf, canonicalKey, matchKey, orgKey, orgStemKey } from "./normalize.ts";
import { type ParsedPersonName, type PersonReading, parsePersonName } from "./person.ts";
import { parseAmount } from "./values.ts";

// ---------------------------------------------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------------------------------------------

export interface ResolverInput {
  /** Mention id; generated as `${docId}#${n}` when absent. Must be unique in the project. */
  id?: string;
  docId: string;
  label: PiiLabel;
  text: string;
  /** Optional left context (≈30 chars before the mention) for honorific / gender cues ("Pana ", "Pani "). */
  before?: string;
  /** Optional offset in the document (enables the "nearest" ambiguity policy). */
  start?: number;
}

export interface ResolverOptions {
  /**
   * What to do with a partial mention ("Kowalski", "J. Nowak", "Janie") compatible with several entities of the
   * same document: "nearest" (default) links it to the entity mentioned closest BEFORE it (needs `start`; falls
   * back to "separate" without it) and flags the entity for review; "separate" puts it into a shared placeholder
   * entity flagged needsReview. On the corpus "nearest" leaves 18 instead of 280 stray mentions (research/resolve.md).
   */
  ambiguity?: "separate" | "nearest";
}

export type LinkReason =
  | "new"
  | "exact"
  | "canonical"
  | "org-legal-form"
  | "org-inflection"
  | "address"
  | "address-partial"
  | "person-full"
  | "person-inflected"
  | "person-initial"
  | "person-upgrade"
  | "person-surname-doc"
  | "person-surname-project"
  | "person-first-doc"
  | "person-first-project"
  | "ambiguous"
  | "manual";

export interface MentionLink {
  mentionId: string;
  entityId: string;
  reason: LinkReason;
  /** 0..1 — how sure the resolver is that the mention belongs to the entity. */
  confidence: number;
  /** For ambiguous links: the competing entity ids. */
  candidates?: string[];
}

export interface PersonIdentity {
  first?: string; // folded given-name key ("jan")
  firstInitial?: string; // folded initial ("j")
  last?: string; // folded surname key, masculine form for adjectives ("kowalski")
  lastInitial?: string;
  gender: Gender | "u";
}

export interface PersonInfo {
  /** Display lemmas (nominative, gender-specific surname): "Jan", "Kowalski" / "Anna", "Kowalska". */
  first?: string;
  last?: string;
  gender: Gender | "u";
  firstCls?: DeclClass;
  /** Class of each part of the surname ("Kamiński-Kruk" → ["m-adj","m-cons"]), gender-neutral (m-adj for -ski/-ska). */
  lastCls?: DeclClass[];
  /** Remaining identity hypotheses (usually 1). */
  hyps: PersonIdentity[];
}

export interface ResolvedEntity {
  /** Stable id ("E12"); never reused or renumbered. */
  id: string;
  label: PiiLabel;
  /** 1-based number within the label, stable (for "[PERSON_NAME_3]"). */
  index: number;
  bucket: string;
  /** Canonical identity key — the seed of the pseudonym ("per|jan|kowalski|m", "id|6773722916"). */
  key: string;
  /** Display form ("Jan Kowalski", "Alfa Logistics sp. z o.o."). */
  canonical: string;
  /** Distinct surface forms, in first-seen order. */
  variants: string[];
  mentionIds: string[];
  docIds: string[];
  needsReview?: boolean;
  reviewReasons?: string[];
  person?: PersonInfo;
}

// ---------------------------------------------------------------------------------------------------------------
// Internal records
// ---------------------------------------------------------------------------------------------------------------

interface MentionRec {
  id: string;
  docId: string;
  start?: number;
  label: PiiLabel;
  text: string;
  before?: string;
  entityId: string;
  reason: LinkReason;
  confidence: number;
  candidates?: string[];
}

interface EntityRec {
  id: string;
  label: PiiLabel;
  index: number;
  bucket: string;
  key: string;
  variants: Map<string, number>; // surface → count
  mentions: Set<string>;
  docs: Map<string, number>; // docId → mention count
  reviewReasons: Set<string>;
  // person
  hyps?: PersonIdentity[];
  personDisplay?: { first?: string; last?: string; firstCls?: DeclClass; lastCls?: DeclClass[]; nomSeen: boolean };
  // address
  addr?: AddressParts;
  // amount
  currency?: string;
  /** Created for an ambiguous partial mention; reused by identical ambiguous mentions, never a link target otherwise. */
  placeholder?: string;
  /** Mention offsets per document (only when inputs carry `start`), for the "nearest" policy. */
  pos?: Map<string, number[]>;
  mergedInto?: string;
  /**
   * Documents whose mentions of this entity were removed for re-processing and may come back (removeDocument). While
   * one is listed, forgetting another document never drops the entity. // added for cleanup
   */
  awaiting?: string[];
}

const PERSON_LABELS: ReadonlySet<PiiLabel> = new Set<PiiLabel>(["PERSON_NAME"]);

type Shape = "full" | "initial" | "last" | "first" | "none";
function shapeOf(r: PersonReading | undefined): Shape {
  if (!r) return "none";
  const hasF = !!r.first,
    hasL = !!r.last,
    fi = !!r.firstInitial,
    li = !!r.lastInitial;
  if (hasF && hasL) return "full";
  if ((fi && hasL) || (hasF && li)) return "initial";
  if (hasL) return "last";
  if (hasF) return "first";
  return "none";
}
const SHAPE_ORDER: Record<Shape, number> = { full: 0, initial: 1, last: 2, first: 3, none: 4 };

const identityOf = (r: PersonReading): PersonIdentity => ({
  first: r.first?.key,
  firstInitial: r.firstInitial ?? (r.first ? r.first.key[0] : undefined),
  last: r.last?.key,
  lastInitial: r.lastInitial ?? (r.last ? r.last.key[0] : undefined),
  gender: r.gender,
});

const genderOk = (a: Gender | "u", b: Gender | "u"): boolean => a === "u" || b === "u" || a === b;

/** Compatibility score of a reading with a hypothesis: -1 = conflict; 2 per matched full field, 1 per initial. */
function compat(r: PersonIdentity, h: PersonIdentity): number {
  if (!genderOk(r.gender, h.gender)) return -1;
  let s = 0;
  if (r.last && h.last) {
    if (r.last !== h.last) return -1;
    s += 2;
  } else if (r.lastInitial && h.lastInitial) {
    if (r.lastInitial !== h.lastInitial) return -1;
    s += 1;
  }
  if (r.first && h.first) {
    if (r.first !== h.first) return -1;
    s += 2;
  } else if (r.firstInitial && h.firstInitial) {
    if (r.firstInitial !== h.firstInitial) return -1;
    s += 1;
  }
  return s;
}

function mergeIdentity(a: PersonIdentity, b: PersonIdentity): PersonIdentity {
  return {
    first: a.first ?? b.first,
    firstInitial: a.firstInitial ?? b.firstInitial,
    last: a.last ?? b.last,
    lastInitial: a.lastInitial ?? b.lastInitial,
    gender: a.gender === "u" ? b.gender : a.gender,
  };
}
const idKey = (h: PersonIdentity): string =>
  `${h.first ?? ""}|${h.firstInitial ?? ""}|${h.last ?? ""}|${h.lastInitial ?? ""}|${h.gender}`;

// ---------------------------------------------------------------------------------------------------------------
// Resolver
// ---------------------------------------------------------------------------------------------------------------

export interface ResolverState {
  version: 1;
  nextEntity: number;
  labelCounters: Record<string, number>;
  mentions: MentionRec[];
  entities: Array<
    Omit<EntityRec, "variants" | "mentions" | "docs" | "reviewReasons" | "pos"> & {
      variants: Array<[string, number]>;
      mentions: string[];
      docs: Array<[string, number]>;
      reviewReasons: string[];
      pos?: undefined;
      posArr?: Array<[string, number[]]>;
    }
  >;
}

export class EntityResolver {
  private readonly opts: Required<ResolverOptions>;
  private nextEntity = 1;
  private labelCounters = new Map<string, number>();
  private mentions = new Map<string, MentionRec>();
  private ents = new Map<string, EntityRec>();
  /** bucket\u0001key → entity (non-person). */
  private keyIdx = new Map<string, string>();
  /** bucket\u0001surface → entity (exact surface wins; survives splits). */
  private surfaceIdx = new Map<string, string>();
  /** org stem key → entities. */
  private orgStemIdx = new Map<string, Set<string>>();
  /** address street|number → entities. */
  private addrIdx = new Map<string, Set<string>>();
  /** amount value → entities. */
  private amountIdx = new Map<string, Set<string>>();
  /** document → currency → count of explicit amounts (dominant currency of bare numbers). */
  private docCur = new Map<string, Map<string, number>>();
  /** person surname key / given-name key → entities. */
  private lastIdx = new Map<string, Set<string>>();
  private firstIdx = new Map<string, Set<string>>();
  private keyCache = new Map<string, string>();
  private docSeq = new Map<string, number>();
  /** placeholder signature → entity (ambiguous partial mentions share one entity). */
  private placeholderIdx = new Map<string, string>();

  constructor(opts: ResolverOptions = {}) {
    this.opts = { ambiguity: opts.ambiguity ?? "nearest" };
  }

  // ---- ingestion ------------------------------------------------------------------------------------------------

  /**
   * Resolve mentions (typically one finished document). Mentions are grouped by document in input order; within a
   * document full person names go first. Returns one link per input mention, in input order.
   */
  addMentions(inputs: readonly ResolverInput[]): MentionLink[] {
    const recs: Array<{ rec: MentionRec; order: number; parsed?: ParsedPersonName; shape: Shape }> = [];
    inputs.forEach((m, order) => {
      let id = m.id;
      if (!id) {
        const n = (this.docSeq.get(m.docId) ?? 0) + 1;
        this.docSeq.set(m.docId, n);
        id = `${m.docId}#${n}`;
      }
      if (this.mentions.has(id)) throw new Error(`duplicate mention id ${id}`);
      const rec: MentionRec = {
        id,
        docId: m.docId,
        start: m.start,
        label: m.label,
        text: m.text,
        before: m.before,
        entityId: "",
        reason: "new",
        confidence: 1,
      };
      if (m.label === "FINANCIAL_AMOUNT") {
        const c = parseAmount(m.text)?.currency;
        if (c) {
          const dm = this.docCur.get(m.docId) ?? new Map<string, number>();
          dm.set(c, (dm.get(c) ?? 0) + 1);
          this.docCur.set(m.docId, dm);
        }
      }
      if (PERSON_LABELS.has(m.label)) {
        const parsed = parsePersonName(m.text, m.before);
        recs.push({ rec, order, parsed, shape: shapeOf(parsed.readings[0]) });
      } else recs.push({ rec, order, shape: "none" });
    });
    // group by document (first-appearance order), persons by shape inside a document
    const docOrder = new Map<string, number>();
    for (const r of recs) if (!docOrder.has(r.rec.docId)) docOrder.set(r.rec.docId, docOrder.size);
    const sorted = [...recs].sort(
      (a, b) =>
        docOrder.get(a.rec.docId)! - docOrder.get(b.rec.docId)! ||
        SHAPE_ORDER[a.shape] - SHAPE_ORDER[b.shape] ||
        a.order - b.order,
    );
    for (const r of sorted) {
      this.mentions.set(r.rec.id, r.rec);
      if (r.parsed && r.parsed.readings.length) this.resolvePerson(r.rec, r.parsed, r.shape);
      else this.resolveByKey(r.rec);
    }
    return recs.map(({ rec }) => this.linkOf(rec));
  }

  private linkOf(rec: MentionRec): MentionLink {
    const l: MentionLink = {
      mentionId: rec.id,
      entityId: rec.entityId,
      reason: rec.reason,
      confidence: rec.confidence,
    };
    if (rec.candidates) l.candidates = rec.candidates;
    return l;
  }

  // ---- entities -------------------------------------------------------------------------------------------------

  private newEntity(label: PiiLabel, bucket: string, key: string): EntityRec {
    const id = `E${this.nextEntity++}`;
    const index = (this.labelCounters.get(label) ?? 0) + 1;
    this.labelCounters.set(label, index);
    const e: EntityRec = {
      id,
      label,
      index,
      bucket,
      key,
      variants: new Map(),
      mentions: new Set(),
      docs: new Map(),
      reviewReasons: new Set(),
    };
    this.ents.set(id, e);
    return e;
  }

  private attach(rec: MentionRec, e: EntityRec, reason: LinkReason, confidence: number, candidates?: string[]): void {
    rec.entityId = e.id;
    rec.reason = reason;
    rec.confidence = confidence;
    if (candidates?.length) rec.candidates = candidates;
    e.mentions.add(rec.id);
    e.variants.set(rec.text, (e.variants.get(rec.text) ?? 0) + 1);
    e.docs.set(rec.docId, (e.docs.get(rec.docId) ?? 0) + 1);
    if (e.awaiting?.includes(rec.docId))
      setAwaiting(
        e,
        e.awaiting.filter((d) => d !== rec.docId),
      );
    if (rec.start !== undefined && e.hyps) {
      e.pos ??= new Map();
      const arr = e.pos.get(rec.docId) ?? (e.pos.set(rec.docId, []), e.pos.get(rec.docId)!);
      let i = arr.length;
      while (i > 0 && arr[i - 1] > rec.start) i--;
      arr.splice(i, 0, rec.start);
    }
    const sk = e.bucket + "\u0001" + rec.text;
    if (!this.surfaceIdx.has(sk)) this.surfaceIdx.set(sk, e.id);
  }

  private alive(id: string): EntityRec | undefined {
    let e = this.ents.get(id);
    while (e?.mergedInto) e = this.ents.get(e.mergedInto);
    return e;
  }

  private cachedKey(label: PiiLabel, text: string): string {
    const k = label + "\u0001" + text;
    let v = this.keyCache.get(k);
    if (v === undefined) {
      v = canonicalKey(label, text);
      this.keyCache.set(k, v);
    }
    return v;
  }

  // ---- non-person ---------------------------------------------------------------------------------------------------

  private resolveByKey(rec: MentionRec): void {
    const label = rec.label;
    const bucket = PERSON_LABELS.has(label) ? "PERSON_NAME:raw" : bucketOf(label);
    // 1. exact surface seen before
    const surf = this.surfaceIdx.get(bucket + "\u0001" + rec.text);
    const se = surf ? this.alive(surf) : undefined;
    if (se) return this.attach(rec, se, "exact", 1);
    const key = PERSON_LABELS.has(label) ? matchKey(rec.text) : this.cachedKey(label, rec.text);
    // amounts: same value, compatible currency
    if (label === "FINANCIAL_AMOUNT") return this.resolveAmount(rec, bucket, key);
    if (label === "POSTAL_ADDRESS") return this.resolveAddress(rec, bucket, key);
    const ke = this.keyIdx.get(bucket + "\u0001" + key);
    const e = ke ? this.alive(ke) : undefined;
    if (e) {
      const reason: LinkReason =
        bucket === "ORGANIZATION_NAME" || bucket === "PROPER_NAME" ? "org-legal-form" : "canonical";
      return this.attach(rec, e, reason, 0.97);
    }
    if (label === "ORGANIZATION_NAME" || label === "PROPER_NAME") {
      const stem = orgStemKey(rec.text);
      const cands = [...(this.orgStemIdx.get(bucket + "\u0001" + stem) ?? [])]
        .map((x) => this.alive(x))
        .filter((x): x is EntityRec => !!x);
      const uniq = [...new Set(cands)];
      if (uniq.length === 1) {
        this.attach(rec, uniq[0], "org-inflection", 0.8);
        this.keyIdx.set(bucket + "\u0001" + key, uniq[0].id);
        return;
      }
      const ne = this.newEntity(label, bucket, `${bucket}|${key}`);
      this.keyIdx.set(bucket + "\u0001" + key, ne.id);
      const set = this.orgStemIdx.get(bucket + "\u0001" + stem) ?? new Set();
      set.add(ne.id);
      this.orgStemIdx.set(bucket + "\u0001" + stem, set);
      if (uniq.length > 1) {
        ne.reviewReasons.add("ambiguous-inflected-org");
        return this.attach(
          rec,
          ne,
          "ambiguous",
          0.5,
          uniq.map((x) => x.id),
        );
      }
      return this.attach(rec, ne, "new", 1);
    }
    const ne = this.newEntity(label, bucket, `${bucket}|${key}`);
    this.keyIdx.set(bucket + "\u0001" + key, ne.id);
    this.attach(rec, ne, "new", 1);
  }

  /** Amounts: same value and compatible currency. A bare number ("95,00") takes the dominant currency of its
   *  document ("0,00" in a PLN invoice ≠ "£0.00" in a GBP one); same-document entities are preferred. */
  private resolveAmount(rec: MentionRec, bucket: string, key: string): void {
    const cur = parseAmount(rec.text)?.currency ?? this.docCurrency(rec.docId);
    const pool = [...(this.amountIdx.get(key) ?? [])].map((x) => this.alive(x)).filter((x): x is EntityRec => !!x);
    const ok = (e: EntityRec) => !cur || !e.currency || e.currency === cur;
    const pick =
      pool.find((e) => e.docs.has(rec.docId) && ok(e)) ?? pool.find((e) => e.currency === cur) ?? pool.find(ok);
    if (pick) {
      pick.currency ??= cur;
      return this.attach(rec, pick, "canonical", 0.9);
    }
    const ne = this.newEntity(rec.label, bucket, `${bucket}|${key}${cur ? "|" + cur : ""}`);
    ne.currency = cur;
    addTo(this.amountIdx, key, ne.id);
    this.attach(rec, ne, "new", 1);
  }

  private docCurrency(docId: string): string | undefined {
    const m = this.docCur.get(docId);
    if (!m) return undefined;
    let best: string | undefined,
      n = 0;
    for (const [c, k] of m)
      if (k > n) {
        best = c;
        n = k;
      }
    return best;
  }

  private resolveAddress(rec: MentionRec, bucket: string, key: string): void {
    const a = addressParts(rec.text);
    if (a.street && a.number) {
      const ik = `${a.street}|${a.number}`;
      const cands = [
        ...new Set([...(this.addrIdx.get(ik) ?? [])].map((x) => this.alive(x)).filter((x): x is EntityRec => !!x)),
      ];
      const ok = cands.filter((e) => {
        const b = e.addr!;
        return (!a.postal || !b.postal || a.postal === b.postal) && (!a.city || !b.city || a.city === b.city);
      });
      if (ok.length) {
        const inDoc = ok.filter((e) => e.docs.has(rec.docId));
        const pick = (inDoc.length === 1 ? inDoc : ok).sort((x, y) => idNum(x.id) - idNum(y.id))[0];
        const exact = this.keyIdx.get(bucket + "\u0001" + key) === pick.id;
        pick.addr = {
          ...pick.addr!,
          postal: pick.addr!.postal ?? a.postal,
          city: pick.addr!.city ?? a.city,
          streetType: pick.addr!.streetType ?? a.streetType,
        };
        const ambiguous = ok.length > 1 && inDoc.length !== 1;
        if (ambiguous) pick.reviewReasons.add("ambiguous-address");
        return this.attach(
          rec,
          pick,
          exact ? "canonical" : ambiguous ? "ambiguous" : "address",
          ambiguous ? 0.5 : exact ? 0.97 : 0.9,
          ambiguous ? ok.map((x) => x.id) : undefined,
        );
      }
      const ne = this.newEntity(rec.label, bucket, `${bucket}|${key}`);
      ne.addr = a;
      const set = this.addrIdx.get(ik) ?? new Set();
      set.add(ne.id);
      this.addrIdx.set(ik, set);
      this.keyIdx.set(bucket + "\u0001" + key, ne.id);
      return this.attach(rec, ne, "new", 1);
    }
    const ke = this.keyIdx.get(bucket + "\u0001" + key);
    const e = ke ? this.alive(ke) : undefined;
    if (e) return this.attach(rec, e, "canonical", 0.9);
    const ne = this.newEntity(rec.label, bucket, `${bucket}|${key}`);
    ne.addr = a;
    this.keyIdx.set(bucket + "\u0001" + key, ne.id);
    this.attach(rec, ne, "new", 1);
  }

  // ---- persons ------------------------------------------------------------------------------------------------------

  private indexPerson(e: EntityRec): void {
    for (const h of e.hyps ?? []) {
      if (h.last) addTo(this.lastIdx, h.last, e.id);
      if (h.first) addTo(this.firstIdx, h.first, e.id);
    }
  }

  private personCandidates(readings: PersonReading[]): EntityRec[] {
    const ids = new Set<string>();
    for (const r of readings) {
      if (r.last) for (const id of this.lastIdx.get(r.last.key) ?? []) ids.add(id);
      else if (r.first) for (const id of this.firstIdx.get(r.first.key) ?? []) ids.add(id);
      if (r.lastInitial && r.first) for (const id of this.firstIdx.get(r.first.key) ?? []) ids.add(id);
    }
    const out = new Map<string, EntityRec>();
    for (const id of ids) {
      const e = this.alive(id);
      if (e && e.hyps && !e.placeholder) out.set(e.id, e);
    }
    return [...out.values()].sort((a, b) => idNum(a.id) - idNum(b.id));
  }

  /** Best compatibility of an entity with a mention: score, and the compatible (reading, hyp) pairs. */
  private score(e: EntityRec, ids: PersonIdentity[]): { s: number; pairs: Array<[PersonIdentity, PersonIdentity]> } {
    let best = -1;
    let pairs: Array<[PersonIdentity, PersonIdentity]> = [];
    for (const r of ids)
      for (const h of e.hyps!) {
        const s = compat(r, h);
        if (s < 0) continue;
        if (s > best) {
          best = s;
          pairs = [[r, h]];
        } else if (s === best) pairs.push([r, h]);
      }
    return { s: best, pairs };
  }

  private resolvePerson(rec: MentionRec, parsed: ParsedPersonName, shape: Shape): void {
    const readings = parsed.readings;
    const ids = readings.map(identityOf);
    const cands = this.personCandidates(readings)
      .map((e) => ({ e, ...this.score(e, ids) }))
      .filter((c) => c.s >= 0);
    const inDoc = (c: { e: EntityRec }) => c.e.docs.has(rec.docId);
    const nominative = readings.some((r) => (r.cases & 1) !== 0);
    let pick: (typeof cands)[number] | undefined;
    let reason: LinkReason = "new";
    let conf = 1;
    let ambiguousWith: string[] | undefined;

    const choose = (
      pool: typeof cands,
      docReason: LinkReason,
      projReason: LinkReason,
      cDoc: number,
      cProj: number,
    ): void => {
      const d = pool.filter(inDoc);
      if (d.length === 1) {
        pick = d[0];
        reason = docReason;
        conf = cDoc;
        return;
      }
      if (d.length > 1) {
        ambiguousWith = d.map((c) => c.e.id);
        if (this.opts.ambiguity === "nearest" && rec.start !== undefined) {
          // the antecedent: the compatible entity mentioned last before this mention
          let bestPos = -1;
          for (const c of d) {
            const arr = c.e.pos?.get(rec.docId) ?? [];
            let lo = 0,
              hi = arr.length;
            while (lo < hi) {
              const mid = (lo + hi) >> 1;
              if (arr[mid] < rec.start) lo = mid + 1;
              else hi = mid;
            }
            const p = lo > 0 ? arr[lo - 1] : -1;
            if (p > bestPos) {
              bestPos = p;
              pick = c;
            }
          }
          if (pick) {
            reason = "ambiguous";
            conf = 0.6;
            pick.e.reviewReasons.add("nearest-antecedent");
          }
        }
        return;
      }
      if (pool.length === 1) {
        pick = pool[0];
        reason = projReason;
        conf = cProj;
        return;
      }
      if (pool.length > 1) ambiguousWith = pool.map((c) => c.e.id);
    };

    if (shape === "full") {
      const full = cands.filter((c) => c.s >= 4);
      if (full.length) {
        const d = full.filter(inDoc);
        pick = (d.length ? d : full)[0];
        reason = nominative ? "person-full" : "person-inflected";
        conf = full.length > 1 ? 0.6 : nominative ? 0.98 : 0.95;
        if (full.length > 1) {
          pick.e.reviewReasons.add("homonym");
          ambiguousWith = full.map((c) => c.e.id);
        }
      } else {
        // upgrade a partial entity (surname-only / initial) that is unique and compatible
        const partial = cands.filter((c) => c.s >= 2 && c.pairs.some(([, h]) => !h.first));
        choose(partial, "person-upgrade", "person-upgrade", 0.85, 0.75);
      }
    } else if (shape === "initial") {
      choose(
        cands.filter((c) => c.s >= 3),
        "person-initial",
        "person-initial",
        0.9,
        0.8,
      );
    } else if (shape === "last") {
      choose(
        cands.filter((c) => c.s >= 2),
        "person-surname-doc",
        "person-surname-project",
        0.9,
        0.7,
      );
    } else if (shape === "first") {
      choose(
        cands.filter((c) => c.s >= 2),
        "person-first-doc",
        "person-first-project",
        0.85,
        0.6,
      );
    }

    if (pick) {
      const e = pick.e;
      // narrow hypotheses with the compatible pairs (intersection), enrich partial entities
      const next = new Map<string, PersonIdentity>();
      for (const [r, h] of pick.pairs) {
        const m = mergeIdentity(h, r);
        next.set(idKey(m), m);
      }
      e.hyps = [...next.values()].slice(0, 8);
      this.indexPerson(e);
      this.updatePersonDisplay(
        e,
        readings.filter((r) => pick!.pairs.some(([ri]) => ri === identityOf(r) || idKey(ri) === idKey(identityOf(r)))),
      );
      if (ambiguousWith && ambiguousWith.length > 1) reason = "ambiguous";
      return this.attach(rec, e, reason, conf, ambiguousWith);
    }
    // ambiguous partial mention: share one placeholder entity per (surface identity, candidate set)
    if (ambiguousWith && shape !== "full") {
      const sig = ids.map(idKey).sort().join(";") + "#" + [...ambiguousWith].sort().join(",");
      const ph = this.placeholderIdx.get(sig);
      const pe = ph ? this.alive(ph) : undefined;
      if (pe) return this.attach(rec, pe, "ambiguous", 0.5, ambiguousWith);
    }
    // new entity with every top reading as a hypothesis
    const hyps = new Map<string, PersonIdentity>();
    for (const r of ids) hyps.set(idKey(r), r);
    const best = ids[0];
    const ne = this.newEntity(
      rec.label,
      "PERSON_NAME",
      `per|${best.first ?? best.firstInitial ?? ""}|${best.last ?? best.lastInitial ?? ""}|${best.gender}`,
    );
    ne.hyps = [...hyps.values()].slice(0, 8);
    this.indexPerson(ne);
    this.updatePersonDisplay(ne, readings);
    if (ambiguousWith) {
      ne.reviewReasons.add(
        shape === "first" ? "ambiguous-first-name" : shape === "last" ? "ambiguous-surname" : "ambiguous-person",
      );
      if (shape !== "full") {
        const sig = ids.map(idKey).sort().join(";") + "#" + [...ambiguousWith].sort().join(",");
        ne.placeholder = sig;
        this.placeholderIdx.set(sig, ne.id);
      }
      return this.attach(rec, ne, "ambiguous", 0.5, ambiguousWith);
    }
    this.attach(rec, ne, "new", 1);
  }

  private updatePersonDisplay(e: EntityRec, readings: PersonReading[]): void {
    const r = readings[0];
    if (!r) return;
    const nom = (r.cases & 1) !== 0;
    const d = e.personDisplay ?? { nomSeen: false };
    const better = !e.personDisplay || (nom && !d.nomSeen);
    if (r.first && (better || !d.first)) {
      d.first = r.first.lemma;
      d.firstCls = r.first.cls;
    }
    if (r.last && (better || !d.last)) {
      d.last = r.last.lemma;
      d.lastCls = r.last.lemma.split("-").map((p) => surnameClassOf(p, r.gender));
    }
    d.nomSeen ||= nom;
    e.personDisplay = d;
  }

  // ---- user actions -------------------------------------------------------------------------------------------------

  /** Merge `sourceIds` into `targetId`. Sources become aliases of the target (ids stay valid for lookups). */
  merge(targetId: string, sourceIds: readonly string[]): void {
    const t = this.alive(targetId);
    if (!t) throw new Error(`unknown entity ${targetId}`);
    for (const sid of sourceIds) {
      const s = this.alive(sid);
      if (!s || s === t) continue;
      for (const mid of s.mentions) {
        const m = this.mentions.get(mid)!;
        m.entityId = t.id;
        m.reason = "manual";
        m.confidence = 1;
        m.candidates = undefined;
        t.mentions.add(mid);
        t.docs.set(m.docId, (t.docs.get(m.docId) ?? 0) + 1);
      }
      for (const [v, c] of s.variants) t.variants.set(v, (t.variants.get(v) ?? 0) + c);
      if (s.awaiting?.length) setAwaiting(t, [...new Set([...(t.awaiting ?? []), ...s.awaiting])]);
      delete s.awaiting;
      if (s.hyps) {
        const seen = new Set((t.hyps ?? []).map(idKey));
        t.hyps = [...(t.hyps ?? []), ...s.hyps.filter((h) => !seen.has(idKey(h)))].slice(0, 16);
        this.indexPerson(t);
      }
      s.mentions.clear();
      s.docs.clear();
      s.variants.clear();
      s.mergedInto = t.id;
      t.reviewReasons.delete("homonym");
    }
    // the user decided: no more review on the target
    t.reviewReasons.clear();
  }

  /** Move the given mentions of an entity into a NEW entity; returns its id. */
  split(entityId: string, mentionIds: readonly string[]): string {
    const e = this.alive(entityId);
    if (!e) throw new Error(`unknown entity ${entityId}`);
    const moving = mentionIds.filter((id) => e.mentions.has(id));
    if (!moving.length) throw new Error("no mentions of the entity given");
    const ne = this.newEntity(e.label, e.bucket, `${e.key}#${this.nextEntity}`);
    for (const mid of moving) this.detach(mid, e);
    for (const mid of moving) {
      const m = this.mentions.get(mid)!;
      this.attach(m, ne, "manual", 1);
      this.surfaceIdx.set(ne.bucket + "\u0001" + m.text, ne.id);
    }
    if (e.hyps) {
      this.rebuildPerson(e);
      this.rebuildPerson(ne);
    }
    if (e.addr) ne.addr = { ...e.addr };
    e.reviewReasons.clear();
    return ne.id;
  }

  /** Move one mention to an existing entity (user correction). */
  assign(mentionId: string, entityId: string): void {
    const m = this.mentions.get(mentionId);
    const t = this.alive(entityId);
    if (!m || !t) throw new Error("unknown mention or entity");
    const from = this.alive(m.entityId);
    if (from === t) return;
    if (from) {
      this.detach(mentionId, from);
      if (from.hyps) this.rebuildPerson(from);
    }
    this.attach(m, t, "manual", 1);
    if (t.hyps) this.rebuildPerson(t);
  }

  /**
   * Add a mention linked directly to a known entity, skipping resolution (propagated forms, user marks with a chosen
   * entity). Throws for an unknown entity or a duplicate mention id.
   */
  addLinked(
    m: ResolverInput & { id: string },
    entityId: string,
    reason: LinkReason = "manual",
    confidence = 1,
  ): MentionLink {
    const e = this.alive(entityId);
    if (!e) throw new Error(`unknown entity ${entityId}`);
    if (this.mentions.has(m.id)) throw new Error(`duplicate mention id ${m.id}`);
    const rec: MentionRec = {
      id: m.id,
      docId: m.docId,
      start: m.start,
      label: m.label,
      text: m.text,
      before: m.before,
      entityId: "",
      reason,
      confidence,
    };
    this.mentions.set(rec.id, rec);
    this.attach(rec, e, reason, confidence);
    return this.linkOf(rec);
  }

  /**
   * Forget one mention (e.g. rejected by the user). An entity left without mentions disappears from entities() but
   * keeps its id and indexes, so a later identical mention revives it (same id → same pseudonym).
   */
  removeMention(mentionId: string): void {
    const m = this.mentions.get(mentionId);
    if (!m) return;
    const e = this.alive(m.entityId);
    if (e) {
      this.detach(mentionId, e);
      if (e.hyps && e.mentions.size) this.rebuildPerson(e);
    }
    this.mentions.delete(mentionId);
  }

  /** True when the id (or the entity it was merged into) exists, even without mentions. */
  hasEntity(entityId: string): boolean {
    return this.alive(entityId) !== undefined;
  }

  hasMention(mentionId: string): boolean {
    return this.mentions.has(mentionId);
  }

  /** Distinct surface forms of an entity with the documents they occur in (first-seen order). */
  surfaces(entityId: string): Array<{ text: string; docIds: string[] }> {
    const e = this.alive(entityId);
    if (!e) return [];
    const by = new Map<string, Set<string>>();
    for (const id of e.mentions) {
      const r = this.mentions.get(id)!;
      const s = by.get(r.text);
      if (s) s.add(r.docId);
      else by.set(r.text, new Set([r.docId]));
    }
    return [...by].map(([text, d]) => ({ text, docIds: [...d] }));
  }

  /**
   * Forget a deleted document completely (added for cleanup): remove its mentions, then drop the entities that only
   * it kept (and entities merged into them), and recompute what the remaining entities derived from its mentions
   * (person name hypotheses, mention offsets, lookup indexes). Returns the dropped entity ids.
   *
   * Only entities the document had mentions of (or was awaited by) can go, and only when they are left without
   * mentions, no other document being re-processed is awaited by them (`awaiting`), and `keep` (resolver ids still
   * referenced outside the resolver, e.g. by rejected mention records) does not list them. Re-processing uses plain
   * removeDocument instead, so the document's entities keep their ids and numbers.
   */
  forgetDocument(docId: string, keep: ReadonlySet<string> = new Set()): string[] {
    const touched = new Set<EntityRec>();
    for (const m of this.mentions.values()) {
      if (m.docId !== docId) continue;
      const e = this.alive(m.entityId);
      if (e) touched.add(e);
    }
    this.removeMentionsOf(docId, false);
    this.docCur.delete(docId);
    this.docSeq.delete(docId);
    for (const e of this.ents.values()) {
      if (!e.awaiting?.includes(docId)) continue;
      setAwaiting(
        e,
        e.awaiting.filter((d) => d !== docId),
      );
      const root = this.alive(e.id);
      if (root) touched.add(root);
    }
    const gone = new Set<EntityRec>();
    for (const root of touched) {
      if (root.mergedInto || root.mentions.size || root.awaiting?.length) continue;
      if (keep.has(root.id)) continue;
      gone.add(root);
    }
    // the dropped roots and every alias merged into them
    const dropped: string[] = [];
    for (const e of this.ents.values()) {
      const root = this.alive(e.id);
      if (!root || gone.has(root)) dropped.push(e.id);
    }
    for (const id of dropped) this.ents.delete(id);
    for (const e of this.ents.values()) {
      e.pos?.delete(docId);
      if (touched.has(e) && e.hyps && !e.mergedInto && e.mentions.size) this.rebuildPerson(e);
    }
    this.rebuildIndexes();
    return dropped;
  }

  /**
   * A re-processed document's detections are in (added for cleanup): entities stop waiting for it, whether or not it
   * contributed to them again. Returns whether anything changed.
   */
  settleDocument(docId: string): boolean {
    let changed = false;
    for (const e of this.ents.values()) {
      if (!e.awaiting?.includes(docId)) continue;
      setAwaiting(
        e,
        e.awaiting.filter((d) => d !== docId),
      );
      changed = true;
    }
    return changed;
  }

  /** Documents that have mentions in the resolver (added for cleanup). */
  documentIds(): Set<string> {
    const out = new Set<string>();
    for (const m of this.mentions.values()) out.add(m.docId);
    return out;
  }

  /** Recompute every lookup index from the entity records (after loading a state or forgetting a document). */
  private rebuildIndexes(): void {
    for (const m of [
      this.keyIdx,
      this.surfaceIdx,
      this.orgStemIdx,
      this.addrIdx,
      this.amountIdx,
      this.lastIdx,
      this.firstIdx,
      this.placeholderIdx,
      this.keyCache,
    ])
      m.clear();
    for (const e of this.ents.values()) {
      if (e.mergedInto) continue;
      for (const v of e.variants.keys()) this.surfaceIdx.set(e.bucket + "\u0001" + v, e.id);
      if (e.hyps) this.indexPerson(e);
      if (e.placeholder) this.placeholderIdx.set(e.placeholder, e.id);
      if (e.bucket === "PERSON_NAME") continue;
      const k = e.key.slice(e.bucket.length + 1).replace(/#\d+$/, "");
      if (!this.keyIdx.has(e.bucket + "\u0001" + k)) this.keyIdx.set(e.bucket + "\u0001" + k, e.id);
      if (e.addr?.street && e.addr.number) addTo(this.addrIdx, `${e.addr.street}|${e.addr.number}`, e.id);
      if (e.label === "FINANCIAL_AMOUNT") addTo(this.amountIdx, k.split("|")[0], e.id);
      if (e.bucket === "ORGANIZATION_NAME" || e.bucket === "PROPER_NAME") {
        for (const v of e.variants.keys()) addTo(this.orgStemIdx, e.bucket + "\u0001" + orgStemKey(v), e.id);
      }
    }
  }

  /**
   * Remove a document's mentions before it is re-processed. Entities keep their ids; empty ones disappear from
   * entities() and wait for the document (`awaiting`) until its detections are in again (settleDocument).
   */
  removeDocument(docId: string): void {
    this.removeMentionsOf(docId, true);
  }

  private removeMentionsOf(docId: string, awaitReturn: boolean): void {
    for (const [id, m] of this.mentions) {
      if (m.docId !== docId) continue;
      const e = this.alive(m.entityId);
      if (e) {
        this.detach(id, e);
        if (awaitReturn && !e.awaiting?.includes(docId)) setAwaiting(e, [...(e.awaiting ?? []), docId]);
      }
      this.mentions.delete(id);
    }
  }

  private detach(mentionId: string, e: EntityRec): void {
    const m = this.mentions.get(mentionId)!;
    e.mentions.delete(mentionId);
    const dc = (e.docs.get(m.docId) ?? 1) - 1;
    if (dc <= 0) e.docs.delete(m.docId);
    else e.docs.set(m.docId, dc);
    const vc = (e.variants.get(m.text) ?? 1) - 1;
    if (vc <= 0) e.variants.delete(m.text);
    else e.variants.set(m.text, vc);
  }

  /** Recompute person hypotheses from the entity's own mentions (after split / assign). */
  private rebuildPerson(e: EntityRec): void {
    let hyps: PersonIdentity[] | undefined;
    e.personDisplay = undefined;
    const ms = [...e.mentions].map((id) => this.mentions.get(id)!);
    ms.sort(
      (a, b) =>
        SHAPE_ORDER[shapeOf(parsePersonName(a.text, a.before).readings[0])] -
        SHAPE_ORDER[shapeOf(parsePersonName(b.text, b.before).readings[0])],
    );
    for (const m of ms) {
      const p = parsePersonName(m.text, m.before);
      const ids = p.readings.map(identityOf);
      if (!ids.length) continue;
      if (!hyps) {
        hyps = ids;
        this.updatePersonDisplay(e, p.readings);
        continue;
      }
      const next = new Map<string, PersonIdentity>();
      for (const r of ids)
        for (const h of hyps)
          if (compat(r, h) >= 0) {
            const x = mergeIdentity(h, r);
            next.set(idKey(x), x);
          }
      if (next.size) hyps = [...next.values()].slice(0, 8);
      this.updatePersonDisplay(e, p.readings);
    }
    e.hyps = hyps ?? [];
    this.indexPerson(e);
  }

  // ---- queries --------------------------------------------------------------------------------------------------

  /** Entity id of a mention (after merges). */
  entityOf(mentionId: string): string | undefined {
    const m = this.mentions.get(mentionId);
    return m ? this.alive(m.entityId)?.id : undefined;
  }

  link(mentionId: string): MentionLink | undefined {
    const m = this.mentions.get(mentionId);
    if (!m) return undefined;
    const l = this.linkOf(m);
    l.entityId = this.alive(m.entityId)?.id ?? m.entityId;
    return l;
  }

  getEntity(id: string): ResolvedEntity | undefined {
    const e = this.alive(id);
    return e && e.mentions.size ? this.view(e) : undefined;
  }

  /** All live entities, in creation order. */
  entities(): ResolvedEntity[] {
    const out: ResolvedEntity[] = [];
    for (const e of this.ents.values()) if (!e.mergedInto && e.mentions.size) out.push(this.view(e));
    return out;
  }

  get mentionCount(): number {
    return this.mentions.size;
  }

  private view(e: EntityRec): ResolvedEntity {
    const variants = [...e.variants.keys()];
    const v: ResolvedEntity = {
      id: e.id,
      label: e.label,
      index: e.index,
      bucket: e.bucket,
      key: e.key,
      canonical: this.canonicalOf(e, variants),
      variants,
      mentionIds: [...e.mentions],
      docIds: [...e.docs.keys()],
    };
    if (e.reviewReasons.size) {
      v.needsReview = true;
      v.reviewReasons = [...e.reviewReasons];
    }
    if (e.hyps) v.person = this.personInfo(e);
    return v;
  }

  private personInfo(e: EntityRec): PersonInfo {
    const h = e.hyps![0] ?? { gender: "u" as const };
    const d = e.personDisplay ?? { nomSeen: false };
    const gender = e.hyps!.every((x) => x.gender === h.gender) ? h.gender : "u";
    let last = d.last;
    if (last && gender !== "u") {
      // gender-specific nominative of adjectival parts ("Kowalski" ↔ "Kowalska")
      last = last
        .split("-")
        .map((p, i) => {
          const cls = d.lastCls?.[i];
          if (cls === "m-adj" && gender === "f") return adjFeminine(p);
          if (cls === "f-adj" && gender === "m") return p.slice(0, -1) + (/[kg]$/i.test(p.slice(0, -1)) ? "i" : "y");
          return p;
        })
        .join("-");
    }
    const lastCls = d.lastCls?.map((c) => (c === "f-adj" ? "m-adj" : c === "indecl" && gender !== "f" ? "indecl" : c));
    return { first: d.first, last, gender, firstCls: d.firstCls, lastCls, hyps: e.hyps!.map((x) => ({ ...x })) };
  }

  private canonicalOf(e: EntityRec, variants: string[]): string {
    if (e.hyps) {
      const p = this.personInfo(e);
      const s = [p.first, p.last].filter(Boolean).join(" ");
      if (s) return s;
    }
    // most frequent, then longest, non-uppercase, single-line variant
    let best = variants[0] ?? "";
    let bestScore = -Infinity;
    for (const v of variants) {
      const upper = v.length > 3 && v === v.toUpperCase() && v !== v.toLowerCase();
      const score = (e.variants.get(v) ?? 0) * 2 + v.length / 10 - (upper ? 5 : 0) - (v.includes("\n") ? 1 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }
    return best.replace(/\s*\n\s*/g, ", ");
  }

  /**
   * Strings worth searching for to find unannotated occurrences of an entity ("find more"): every surface variant,
   * and for persons every case form of the full name, the surname alone, initials and upper-case variants.
   */
  searchVariants(entityId: string): string[] {
    const e = this.alive(entityId);
    if (!e) return [];
    const out = new Set<string>(e.variants.keys());
    if (e.hyps) {
      const p = this.personInfo(e);
      if (p.last && p.lastCls && p.gender !== "u") {
        const g = p.gender;
        const parts = p.last.split("-");
        for (const c of CASES) {
          const ln = parts
            .map((part, i) => {
              const cls = p.lastCls![i] ?? "indecl";
              const eff: DeclClass =
                cls === "m-adj" ? (g === "f" ? "f-adj" : "m-adj") : cls === "m-cons" && g === "f" ? "indecl" : cls;
              return inflect(part, eff, c);
            })
            .join("-");
          out.add(ln);
          if (p.first && p.firstCls) {
            const fn = paradigm(p.first, p.firstCls)[c];
            out.add(`${fn} ${ln}`);
            out.add(`${p.first[0]}. ${ln}`);
          }
        }
        if (p.first) {
          out.add(`${p.last} ${p.first}`);
          out.add(`${p.first} ${p.last}`.toUpperCase());
        }
      }
    } else if (e.bucket === "ORGANIZATION_NAME") {
      for (const v of e.variants.keys()) out.add(titleCase(orgKey(v)));
    }
    out.delete("");
    return [...out];
  }

  // ---- persistence ------------------------------------------------------------------------------------------------

  exportState(): ResolverState {
    return {
      version: 1,
      nextEntity: this.nextEntity,
      labelCounters: Object.fromEntries(this.labelCounters),
      mentions: [...this.mentions.values()].map((m) => ({ ...m })),
      entities: [...this.ents.values()].map((e) => ({
        ...e,
        variants: [...e.variants],
        mentions: [...e.mentions],
        docs: [...e.docs],
        reviewReasons: [...e.reviewReasons],
        pos: undefined,
        posArr: e.pos ? [...e.pos] : undefined,
      })),
    };
  }

  static fromState(s: ResolverState, opts?: ResolverOptions): EntityResolver {
    const r = new EntityResolver(opts);
    r.nextEntity = s.nextEntity;
    r.labelCounters = new Map(Object.entries(s.labelCounters));
    for (const m of s.mentions) r.mentions.set(m.id, { ...m });
    for (const x of s.entities) {
      const e: EntityRec = {
        ...x,
        variants: new Map(x.variants),
        mentions: new Set(x.mentions),
        docs: new Map(x.docs),
        reviewReasons: new Set(x.reviewReasons),
        pos: x.posArr ? new Map(x.posArr) : undefined,
      };
      delete (e as { posArr?: unknown }).posArr;
      r.ents.set(e.id, e);
    }
    r.rebuildIndexes();
    for (const m of s.mentions) {
      const n = Number(/#(\d+)$/.exec(m.id)?.[1] ?? 0);
      if (n > (r.docSeq.get(m.docId) ?? 0)) r.docSeq.set(m.docId, n);
    }
    return r;
  }
}

/** Sets (or clears, when empty) the documents an entity waits for. // added for cleanup */
function setAwaiting(e: EntityRec, docs: string[]): void {
  if (docs.length) e.awaiting = docs;
  else delete e.awaiting;
}

function addTo(m: Map<string, Set<string>>, k: string, v: string): void {
  const s = m.get(k);
  if (s) s.add(v);
  else m.set(k, new Set([v]));
}

const idNum = (id: string): number => Number(id.slice(1)) || 0;

/** Folded display helper exported for tests. */
export const personKey = (first: string | undefined, last: string | undefined, gender: Gender | "u"): string =>
  `per|${first ? foldKey(first) : ""}|${last ? foldKey(last) : ""}|${gender}`;
