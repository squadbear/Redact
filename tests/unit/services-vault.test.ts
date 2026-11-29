import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearDb } from "./services-fakes";

vi.mock("@/services/documents", async () => (await import("./services-fakes")).documentsModule);
vi.mock("@/services/inference", async () => (await import("./services-fakes")).inferenceModule);
vi.mock("@/services/entities", async () => (await import("./services-fakes")).entitiesModule);

import { db } from "@/services/db";
import { createProject } from "@/services/project";
import {
  decrypt,
  encrypt,
  exportKey,
  fromBase64,
  importKey,
  isEnvelope,
  PBKDF2_ITERATIONS,
  readKeyFile,
  toBase64,
} from "@/services/vault";

beforeEach(clearDb);

describe("vault", () => {
  it("round-trips with PBKDF2 600k + AES-GCM and rejects a wrong passphrase", async () => {
    const env = await encrypt("Jan Kowalski -> Adam Nowak", "correct horse battery");
    expect(env.v).toBe(1);
    expect(env.kdf).toEqual({ name: "PBKDF2", hash: "SHA-256", iterations: PBKDF2_ITERATIONS });
    expect(fromBase64(env.salt)).toHaveLength(16);
    expect(fromBase64(env.iv)).toHaveLength(12);
    expect(JSON.stringify(env)).not.toContain("Kowalski");
    expect(new TextDecoder().decode(await decrypt(env, "correct horse battery"))).toBe("Jan Kowalski -> Adam Nowak");
    await expect(decrypt(env, "wrong horse battery")).rejects.toThrow("Wrong passphrase, or the file is damaged.");
  });

  it("uses a fresh salt and IV each time and detects tampering", async () => {
    const a = await encrypt("same", "passphrase-1", 100_000);
    const b = await encrypt("same", "passphrase-1", 100_000);
    expect(a.salt).not.toBe(b.salt);
    expect(a.iv).not.toBe(b.iv);
    const ct = fromBase64(a.ct);
    ct[0] ^= 1;
    await expect(decrypt({ ...a, ct: toBase64(ct) }, "passphrase-1")).rejects.toThrow(/Wrong passphrase/);
    await expect(decrypt({ ...a, kdf: { ...a.kdf, iterations: 10 } }, "passphrase-1")).rejects.toThrow(/Unsupported/);
  });

  it("base64 handles large binary input", () => {
    const big = new Uint8Array(100_000).map((_, i) => (i * 31) & 255);
    expect(fromBase64(toBase64(big))).toEqual(big);
  });
});

describe("key files", () => {
  it("exports and re-imports a plain JSON key", async () => {
    const p = await createProject("A");
    await db.entities.put({
      id: "e1",
      projectId: p.id,
      label: "PERSON_NAME",
      canonical: "Jan Kowalski",
      variants: [],
      pseudonym: "Adam Nowak",
      index: 1,
      mentionCount: 1,
      docCount: 1,
    });
    const blob = await exportKey(p.id);
    const parsed = JSON.parse(await blob.text());
    expect(parsed.kind).toBe("pseudoano.key");
    expect(parsed.data.secret).toBe(p.secret);
    const file = new File([blob], "key.json");
    expect(await importKey(p.id, file)).toEqual({ entities: 1 });
  });

  it("encrypts with a passphrase and needs it to import", async () => {
    const p = await createProject("A");
    await expect(exportKey(p.id, "short")).rejects.toThrow(/at least 8/);
    const blob = await exportKey(p.id, "a long passphrase");
    const text = await blob.text();
    expect(isEnvelope(JSON.parse(text))).toBe(true);
    expect(text).not.toContain(p.secret);
    await expect(importKey(p.id, new File([text], "k.json"))).rejects.toThrow(/encrypted/);
    await expect(importKey(p.id, new File([text], "k.json"), "not the passphrase")).rejects.toThrow(/Wrong passphrase/);
    expect(await importKey(p.id, new File([text], "k.json"), "a long passphrase")).toEqual({ entities: 0 });
  });

  it("explains CSV and garbage inputs", async () => {
    await expect(readKeyFile("\uFEFFentity_id,label\n1,PERSON_NAME")).rejects.toThrow(
      /To use a CSV key, open Restore agent reply/,
    );
    await expect(readKeyFile("{not json")).rejects.toThrow(/not a key file exported by this app/);
    await expect(readKeyFile('{"kind":"pseudoano.key","v":2,"data":{}}')).rejects.toThrow(
      /Unsupported key file version/,
    );
  });
});
