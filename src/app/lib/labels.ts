// Human-readable PII label metadata + colour classes for the UI. Class names are written out literally so the
// Tailwind scanner sees them (never build "bg-pii-" + group at runtime).
import { LABEL_GROUP, type LabelGroup, PII_LABELS, type PiiLabel } from "@/core/types";

export interface LabelInfo {
  name: string;
  description: string;
}

export const LABEL_INFO: Record<PiiLabel, LabelInfo> = {
  PERSON_NAME: { name: "Person name", description: "First names, surnames and full names of people." },
  PERSON_ALIAS: {
    name: "Alias / nickname",
    description: "Nicknames, pseudonyms and usernames that point to a person.",
  },
  PERSON_IDENTIFIER: { name: "Personal ID number", description: "PESEL, national ID and social security numbers." },
  PERSON_ATTRIBUTE: {
    name: "Personal attribute",
    description: "Age, gender, nationality and similar traits of a person.",
  },
  PERSON_ROLE_OR_TITLE: {
    name: "Role or title",
    description: 'Job titles and roles ("prezes zarządu", "pełnomocnik"). Kept by default.',
  },
  DATE_OF_BIRTH: { name: "Date of birth", description: "Birth dates of people." },
  DATE_TIME: {
    name: "Date / time",
    description: "Generic dates and times. Kept by default (low re-identification risk).",
  },
  EMAIL_ADDRESS: { name: "E-mail address", description: "Personal and work e-mail addresses." },
  PHONE_NUMBER: { name: "Phone number", description: "Landline, mobile and fax numbers." },
  CONTACT_HANDLE: { name: "Contact handle", description: "Messenger, social media and other contact handles." },
  POSTAL_ADDRESS: { name: "Postal address", description: "Street addresses, postal codes and full mailing addresses." },
  LOCATION: { name: "Location", description: "Cities, regions, places and landmarks tied to a person." },
  GEO_LOCATION: { name: "Geo coordinates", description: "Latitude/longitude and other precise coordinates." },
  IP_ADDRESS: { name: "IP address", description: "IPv4 and IPv6 addresses." },
  DEVICE_IDENTIFIER: { name: "Device ID", description: "IMEI, MAC addresses, serial numbers of devices." },
  IDENTIFYING_LINK: { name: "Identifying link", description: "URLs that reveal a person (profiles, personal pages)." },
  URL: { name: "URL", description: "Web addresses. Company sites often contain a person's name." },
  ACCOUNT_IDENTIFIER: { name: "Account ID", description: "Customer, user and contract account numbers." },
  AUTH_SECRET: { name: "Secret / password", description: "Passwords, PINs, API keys and other credentials." },
  BANK_ACCOUNT_IDENTIFIER: { name: "Bank account", description: "IBAN / NRB bank account numbers." },
  PAYMENT_CARD: { name: "Payment card", description: "Credit and debit card numbers." },
  PAYMENT_CARD_SECURITY: { name: "Card security code", description: "CVV/CVC codes and card expiry data." },
  FINANCIAL_AMOUNT: { name: "Amount", description: "Monetary amounts. Kept by default; can be scaled consistently." },
  DOCUMENT_IDENTIFIER: { name: "ID document number", description: "Passport, ID card and driving licence numbers." },
  DOCUMENT_REFERENCE: {
    name: "Document reference",
    description: "Case numbers (sygnatury), invoice and file references.",
  },
  VEHICLE_IDENTIFIER: { name: "Vehicle ID", description: "Licence plates and VIN numbers." },
  ORGANIZATION_NAME: { name: "Organization", description: "Company, institution and other organization names." },
  ORGANIZATION_IDENTIFIER: {
    name: "Organization ID",
    description: "NIP, REGON, KRS and other business registry numbers.",
  },
  PROPER_NAME: { name: "Proper name", description: "Other proper names: products, projects, brands tied to a person." },
  HEALTH_DATA: {
    name: "Health data",
    description: "Diagnoses, treatments, disabilities. Flagged for review, not auto-masked.",
  },
  BIOMETRIC_DATA: { name: "Biometric data", description: "Fingerprints, face and voice data." },
  ETHNIC_ORIGIN: { name: "Ethnic origin", description: "Racial or ethnic origin (GDPR special category)." },
  POLITICAL_OPINION: { name: "Political opinion", description: "Political views and party affiliation." },
  RELIGION_OR_BELIEF: { name: "Religion or belief", description: "Religious or philosophical beliefs." },
  SEXUAL_ORIENTATION: { name: "Sexual orientation", description: "Sexual orientation or sex life." },
  TRADE_UNION_MEMBERSHIP: { name: "Trade union", description: "Trade union membership." },
  CRIMINAL_OFFENCE_DATA: {
    name: "Criminal offence",
    description: "Convictions and offences. Flagged for review, not auto-masked.",
  },
};

export interface GroupInfo {
  name: string;
  description: string;
}

/** Display order of label groups (most common in legal documents first). */
export const GROUP_ORDER: readonly LabelGroup[] = [
  "person",
  "org",
  "address",
  "contact",
  "id",
  "financial",
  "secret",
  "sensitive",
  "datetime",
  "other",
];

export const GROUP_INFO: Record<LabelGroup, GroupInfo> = {
  person: { name: "People", description: "Names, aliases, attributes and roles of natural persons." },
  org: { name: "Organizations", description: "Company and institution names and registry numbers." },
  address: { name: "Places", description: "Addresses, locations and coordinates." },
  contact: { name: "Contact & web", description: "E-mail, phone, handles, URLs and IP addresses." },
  id: { name: "Identifiers", description: "Personal, document, vehicle, device and account identifiers." },
  financial: { name: "Financial", description: "Bank accounts, payment cards and amounts." },
  secret: { name: "Secrets", description: "Credentials and card security codes." },
  sensitive: { name: "Special categories", description: "GDPR art. 9/10 data: health, beliefs, criminal records..." },
  datetime: { name: "Dates", description: "Generic dates and times." },
  other: { name: "Other", description: "Everything else." },
};

/** Labels grouped in GROUP_ORDER, each group in PII_LABELS order. Empty groups omitted. */
export const LABELS_BY_GROUP: ReadonlyArray<{ group: LabelGroup; labels: PiiLabel[] }> = GROUP_ORDER.map((group) => ({
  group,
  labels: PII_LABELS.filter((l) => LABEL_GROUP[l] === group),
})).filter((g) => g.labels.length > 0);

export interface GroupClasses {
  /** Soft fill for highlights / chips. */
  bg: string;
  /** Stronger fill for hover / active highlights. */
  bgStrong: string;
  /** Solid border / underline colour. */
  border: string;
  /** Coloured text (icons, small accents). */
  text: string;
  /** Solid dot / swatch. */
  dot: string;
  /** Focus/selection ring in the group colour. */
  ring: string;
}

const GROUP_CLASSES: Record<LabelGroup, GroupClasses> = {
  person: {
    bg: "bg-pii-person/20",
    bgStrong: "bg-pii-person/35",
    border: "border-pii-person",
    text: "text-pii-person",
    dot: "bg-pii-person",
    ring: "ring-pii-person",
  },
  contact: {
    bg: "bg-pii-contact/20",
    bgStrong: "bg-pii-contact/35",
    border: "border-pii-contact",
    text: "text-pii-contact",
    dot: "bg-pii-contact",
    ring: "ring-pii-contact",
  },
  address: {
    bg: "bg-pii-address/20",
    bgStrong: "bg-pii-address/35",
    border: "border-pii-address",
    text: "text-pii-address",
    dot: "bg-pii-address",
    ring: "ring-pii-address",
  },
  id: {
    bg: "bg-pii-id/20",
    bgStrong: "bg-pii-id/35",
    border: "border-pii-id",
    text: "text-pii-id",
    dot: "bg-pii-id",
    ring: "ring-pii-id",
  },
  financial: {
    bg: "bg-pii-financial/20",
    bgStrong: "bg-pii-financial/35",
    border: "border-pii-financial",
    text: "text-pii-financial",
    dot: "bg-pii-financial",
    ring: "ring-pii-financial",
  },
  org: {
    bg: "bg-pii-org/20",
    bgStrong: "bg-pii-org/35",
    border: "border-pii-org",
    text: "text-pii-org",
    dot: "bg-pii-org",
    ring: "ring-pii-org",
  },
  secret: {
    bg: "bg-pii-secret/20",
    bgStrong: "bg-pii-secret/35",
    border: "border-pii-secret",
    text: "text-pii-secret",
    dot: "bg-pii-secret",
    ring: "ring-pii-secret",
  },
  sensitive: {
    bg: "bg-pii-sensitive/20",
    bgStrong: "bg-pii-sensitive/35",
    border: "border-pii-sensitive",
    text: "text-pii-sensitive",
    dot: "bg-pii-sensitive",
    ring: "ring-pii-sensitive",
  },
  datetime: {
    bg: "bg-pii-datetime/20",
    bgStrong: "bg-pii-datetime/35",
    border: "border-pii-datetime",
    text: "text-pii-datetime",
    dot: "bg-pii-datetime",
    ring: "ring-pii-datetime",
  },
  other: {
    bg: "bg-pii-other/20",
    bgStrong: "bg-pii-other/35",
    border: "border-pii-other",
    text: "text-pii-other",
    dot: "bg-pii-other",
    ring: "ring-pii-other",
  },
};

export function groupColorClass(group: LabelGroup): GroupClasses {
  return GROUP_CLASSES[group];
}

export function labelColorClass(label: PiiLabel): GroupClasses {
  return GROUP_CLASSES[LABEL_GROUP[label] ?? "other"];
}

/** CSS custom property holding the label's colour, for canvas/SVG/inline styles: `var(--color-pii-person)`. */
export function labelColorVar(label: PiiLabel): string {
  return `var(--color-pii-${LABEL_GROUP[label] ?? "other"})`;
}

export function labelName(label: PiiLabel): string {
  return LABEL_INFO[label]?.name ?? label;
}

/** Case-insensitive match on label id, display name, description and group name (for pickers / filters). */
export function labelMatches(label: PiiLabel, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const info = LABEL_INFO[label];
  return [label, label.replace(/_/g, " "), info.name, info.description, GROUP_INFO[LABEL_GROUP[label]].name].some((s) =>
    s.toLowerCase().includes(q),
  );
}
