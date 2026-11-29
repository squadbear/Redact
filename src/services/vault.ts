// Key file ("original -> pseudonym" mapping + project secret) and its optional encryption.
// The key file contains PII by design. With a passphrase it is sealed with AES-GCM-256 under a PBKDF2-SHA256
// (600,000 iterations, OWASP 2023) derived key; envelope = { v: 1, kdf, salt, iv, ct } with base64 fields.
import type { OutputMode } from "../core/types";
import { exportKeyData, importKeyData, type KeyFileData } from "./entities";

export const PBKDF2_ITERATIONS = 600_000;
const MIN_ITERATIONS = 100_000;
const MAX_ITERATIONS = 10_000_000;
const SALT_BYTES = 16;
const IV_BYTES = 12;
/** Binds ciphertexts to this format (AES-GCM additional authenticated data). */
const AAD = new TextEncoder().encode("pseudoano-vault-v1");
export const MIN_PASSPHRASE_LENGTH = 8;

export interface VaultEnvelope {
  v: 1;
  kdf: { name: "PBKDF2"; hash: "SHA-256"; iterations: number };
  salt: string;
  iv: string;
  ct: string;
}

/** Wrapper written around the entities' KeyFileData so a key file is recognizable. */
export interface KeyFile {
  kind: "pseudoano.key";
  v: 1;
  exportedAt: string;
  data: KeyFileData;
}

// ------------------------------------------------------------------------------------------------ base64

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// ------------------------------------------------------------------------------------------------ crypto

async function deriveKey(passphrase: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(passphrase.normalize("NFC")),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function encrypt(
  data: Uint8Array<ArrayBuffer> | string,
  passphrase: string,
  iterations = PBKDF2_ITERATIONS,
): Promise<VaultEnvelope> {
  if (!passphrase) throw new Error("A passphrase is required to encrypt the key file.");
  const plain = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const key = await deriveKey(passphrase, salt, iterations);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: AAD }, key, plain));
  return {
    v: 1,
    kdf: { name: "PBKDF2", hash: "SHA-256", iterations },
    salt: toBase64(salt),
    iv: toBase64(iv),
    ct: toBase64(ct),
  };
}

export function isEnvelope(x: unknown): x is VaultEnvelope {
  if (typeof x !== "object" || x === null) return false;
  const e = x as Partial<VaultEnvelope>;
  return (
    e.v === 1 &&
    typeof e.salt === "string" &&
    typeof e.iv === "string" &&
    typeof e.ct === "string" &&
    typeof e.kdf === "object" &&
    e.kdf !== null &&
    e.kdf.name === "PBKDF2"
  );
}

export async function decrypt(env: VaultEnvelope, passphrase: string): Promise<Uint8Array<ArrayBuffer>> {
  if (!isEnvelope(env) || env.kdf.hash !== "SHA-256") throw new Error("Unsupported encrypted file format.");
  const it = env.kdf.iterations;
  if (!Number.isInteger(it) || it < MIN_ITERATIONS || it > MAX_ITERATIONS)
    throw new Error("Unsupported encrypted file format.");
  let salt: Uint8Array<ArrayBuffer>, iv: Uint8Array<ArrayBuffer>, ct: Uint8Array<ArrayBuffer>;
  try {
    salt = fromBase64(env.salt);
    iv = fromBase64(env.iv);
    ct = fromBase64(env.ct);
  } catch {
    throw new Error("The encrypted file is damaged.");
  }
  if (salt.length < SALT_BYTES || iv.length !== IV_BYTES) throw new Error("The encrypted file is damaged.");
  const key = await deriveKey(passphrase, salt, it);
  try {
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: AAD }, key, ct));
  } catch {
    throw new Error("Wrong passphrase, or the file is damaged.");
  }
}

export function checkPassphrase(passphrase: string): void {
  if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(`Use a passphrase of at least ${MIN_PASSPHRASE_LENGTH} characters.`);
  }
}

/** Plain bytes, or the JSON envelope when a passphrase is given. */
export async function seal(
  content: string,
  passphrase?: string,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; encrypted: boolean }> {
  if (!passphrase) return { bytes: new TextEncoder().encode(content), encrypted: false };
  checkPassphrase(passphrase);
  return { bytes: new TextEncoder().encode(JSON.stringify(await encrypt(content, passphrase))), encrypted: true };
}

// ------------------------------------------------------------------------------------------------ key files

/** `mode`: the export's output-mode override, so the mappings match the exported documents. */
export async function keyFileJson(projectId: string, mode?: OutputMode): Promise<string> {
  const file: KeyFile = {
    kind: "pseudoano.key",
    v: 1,
    exportedAt: new Date().toISOString(),
    data: await exportKeyData(projectId, mode),
  };
  return JSON.stringify(file);
}

/** JSON key file for re-import (restores pseudonyms, locks and the project secret). */
export async function exportKey(projectId: string, passphrase?: string): Promise<Blob> {
  const { bytes } = await seal(await keyFileJson(projectId), passphrase);
  return new Blob([bytes], { type: "application/json" });
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const NOT_A_KEY = "This is not a key file exported by this app.";

function collectionKeyFormatError(text: string): Error {
  return new Error(
    /^(?:original|entity_id),/.test(text.trimStart())
      ? "Use a JSON key to import collection settings. To use a CSV key, open Restore agent reply."
      : NOT_A_KEY,
  );
}

export async function readKeyFile(text: string, passphrase?: string): Promise<KeyFileData> {
  let parsed = parseJson(text.replace(/^\uFEFF/, ""));
  if (parsed === undefined) throw collectionKeyFormatError(text);
  if (isEnvelope(parsed)) {
    if (!passphrase) throw new Error("This key file is encrypted. Enter its passphrase.");
    const inner = new TextDecoder().decode(await decrypt(parsed, passphrase));
    parsed = parseJson(inner);
    if (parsed === undefined) throw collectionKeyFormatError(inner);
  }
  return unwrapKeyFile(parsed);
}

export function unwrapKeyFile(parsed: unknown): KeyFileData {
  if (typeof parsed !== "object" || parsed === null) throw new Error(NOT_A_KEY);
  const wrapped = parsed as Partial<KeyFile>;
  if (wrapped.kind === "pseudoano.key") {
    if (wrapped.v !== 1 || typeof wrapped.data !== "object" || wrapped.data === null)
      throw new Error("Unsupported key file version.");
    return wrapped.data;
  }
  return parsed as KeyFileData;
}

export async function importKey(projectId: string, file: File, passphrase?: string): Promise<{ entities: number }> {
  if (file.size > 200 * 1024 * 1024) throw new Error("The key file is too large.");
  return importKeyData(projectId, await readKeyFile(await file.text(), passphrase));
}
