// Shared domain types. Pure TS: no DOM, no Node APIs — used by the app, workers, Node scripts and tests.

/** The 37 entity types emitted by bardsai/eu-pii-anonimization-multilang-v3 (BIO tags stripped). */
export const PII_LABELS = [
  "PERSON_NAME",
  "PERSON_ALIAS",
  "PERSON_IDENTIFIER",
  "PERSON_ATTRIBUTE",
  "PERSON_ROLE_OR_TITLE",
  "DATE_OF_BIRTH",
  "DATE_TIME",
  "EMAIL_ADDRESS",
  "PHONE_NUMBER",
  "CONTACT_HANDLE",
  "POSTAL_ADDRESS",
  "LOCATION",
  "GEO_LOCATION",
  "IP_ADDRESS",
  "DEVICE_IDENTIFIER",
  "IDENTIFYING_LINK",
  "URL",
  "ACCOUNT_IDENTIFIER",
  "AUTH_SECRET",
  "BANK_ACCOUNT_IDENTIFIER",
  "PAYMENT_CARD",
  "PAYMENT_CARD_SECURITY",
  "FINANCIAL_AMOUNT",
  "DOCUMENT_IDENTIFIER",
  "DOCUMENT_REFERENCE",
  "VEHICLE_IDENTIFIER",
  "ORGANIZATION_NAME",
  "ORGANIZATION_IDENTIFIER",
  "PROPER_NAME",
  "HEALTH_DATA",
  "BIOMETRIC_DATA",
  "ETHNIC_ORIGIN",
  "POLITICAL_OPINION",
  "RELIGION_OR_BELIEF",
  "SEXUAL_ORIENTATION",
  "TRADE_UNION_MEMBERSHIP",
  "CRIMINAL_OFFENCE_DATA",
] as const;
export type PiiLabel = (typeof PII_LABELS)[number];

export type LabelGroup =
  | "person"
  | "contact"
  | "address"
  | "id"
  | "financial"
  | "org"
  | "secret"
  | "sensitive"
  | "datetime"
  | "other";

export const LABEL_GROUP: Record<PiiLabel, LabelGroup> = {
  PERSON_NAME: "person",
  PERSON_ALIAS: "person",
  PERSON_ATTRIBUTE: "person",
  PERSON_ROLE_OR_TITLE: "person",
  DATE_OF_BIRTH: "person",
  EMAIL_ADDRESS: "contact",
  PHONE_NUMBER: "contact",
  CONTACT_HANDLE: "contact",
  IDENTIFYING_LINK: "contact",
  URL: "contact",
  IP_ADDRESS: "contact",
  POSTAL_ADDRESS: "address",
  LOCATION: "address",
  GEO_LOCATION: "address",
  PERSON_IDENTIFIER: "id",
  DOCUMENT_IDENTIFIER: "id",
  VEHICLE_IDENTIFIER: "id",
  DEVICE_IDENTIFIER: "id",
  ACCOUNT_IDENTIFIER: "id",
  DOCUMENT_REFERENCE: "id",
  BANK_ACCOUNT_IDENTIFIER: "financial",
  PAYMENT_CARD: "financial",
  FINANCIAL_AMOUNT: "financial",
  ORGANIZATION_NAME: "org",
  ORGANIZATION_IDENTIFIER: "org",
  PROPER_NAME: "org",
  AUTH_SECRET: "secret",
  PAYMENT_CARD_SECURITY: "secret",
  HEALTH_DATA: "sensitive",
  BIOMETRIC_DATA: "sensitive",
  ETHNIC_ORIGIN: "sensitive",
  POLITICAL_OPINION: "sensitive",
  RELIGION_OR_BELIEF: "sensitive",
  SEXUAL_ORIENTATION: "sensitive",
  TRADE_UNION_MEMBERSHIP: "sensitive",
  CRIMINAL_OFFENCE_DATA: "sensitive",
  DATE_TIME: "datetime",
};

/** A detected or user-marked region of a document's text. Offsets are UTF-16 code-unit offsets into DocText.text. */
export interface Span {
  start: number;
  end: number;
  label: PiiLabel;
  text: string;
  /** 0..1 confidence when known (model mean probability of the winning type; rules = 1). */
  score?: number;
}

export type MentionSource = "model" | "rule" | "manual" | "search" | "propagated";
/**
 * auto      = detected (model / rule / propagation), applied on export unless rejected
 * accepted  = confirmed by the user (applied)
 * rejected  = user said "not PII" (never applied)
 * suggested = review hint only (e.g. health/criminal keyword, low-confidence inflected match); NOT applied until accepted
 */
export type MentionStatus = "auto" | "accepted" | "rejected" | "suggested";
/** Statuses whose mentions are replaced in outputs. */
export const APPLIED_STATUSES: ReadonlySet<MentionStatus> = new Set<MentionStatus>(["auto", "accepted"]);

/** A Span placed in a specific document of a project and linked to a resolved Entity. */
export interface Mention extends Span {
  id: string;
  docId: string;
  source: MentionSource;
  status: MentionStatus;
  entityId?: string;
}

/** A real-world thing (person, company, IBAN...) that may be mentioned many times, across many documents. */
export interface Entity {
  id: string;
  projectId: string;
  label: PiiLabel;
  /** Display form, e.g. the longest nominative-looking mention ("Jan Kowalski"). */
  canonical: string;
  /** Normalized surface forms seen so far (used for matching and "find more"). */
  variants: string[];
  /** Replacement used in pseudonymization mode; stable for the lifetime of the project. */
  pseudonym: string;
  /** User edited the pseudonym — never regenerate it. */
  pseudonymLocked?: boolean;
  /** User decided this is not PII: keep original text everywhere. */
  ignored?: boolean;
}

/** How a mention is rendered in the output document. */
export type OutputMode =
  | "redact" // ██████ (black bar / block chars), irreversible
  | "label" // [PERSON_NAME]
  | "indexed" // [PERSON_NAME_3] — consistent per entity across the project
  | "pseudonym"; // realistic surrogate ("Adam Nowak"), consistent per entity across the project

export type DocFormat = "pdf" | "docx" | "txt";
