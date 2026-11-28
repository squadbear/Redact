// Entity resolution (coreference across a project) — public API.
export {
  EntityResolver,
  type LinkReason,
  type MentionLink,
  type PersonIdentity,
  type PersonInfo,
  type ResolvedEntity,
  type ResolverInput,
  type ResolverOptions,
  type ResolverState,
} from "./cluster.ts";
export {
  analyzeFirstName,
  analyzeSurname,
  analyzeSurnameCompound,
  type Case,
  type DeclClass,
  type Gender,
  inflect,
  paradigm,
} from "./morph-pl.ts";
export {
  addressParts,
  bucketOf,
  canonicalEmail,
  canonicalIban,
  canonicalIdentifier,
  canonicalKey,
  canonicalPhone,
  canonicalUrl,
  matchKey,
  orgKey,
  orgParts,
  placeKey,
  plStem,
} from "./normalize.ts";
export { type ParsedPersonName, type PersonReading, parsePersonName } from "./person.ts";
export { dateKey, formatAmount, formatDate, parseAmount, parseDate, plAmountWords, shiftDate } from "./values.ts";
