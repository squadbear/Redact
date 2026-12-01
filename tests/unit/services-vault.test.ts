import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearDb } from "./services-fakes";

vi.mock("@/services/documents", async () => (await import("./services-fakes")).documentsModule);
vi.mock("@/services/inference", async () => (await import("./services-fakes")).inferenceModule);
vi.mock("@/services/entities", async () => (await import("./services-fakes")).entitiesModule);

import { createProject } from "@/services/project";
import {
  decrypt,
  encrypt,
  fromBase64,
  isEnvelope,
  keyFileJson,
  PBKDF2_ITERATIONS,
  seal,
  toBase64,
} from "@/services/vault";

beforeEach(clearDb);

describe("vault", () => {
  it("round-trips with PBKDF2 600k + AES-GCM and rejects a wrong passphrase", async () => {
    const env = await encrypt("Jan Kowalski -> [PERSON_NAME_1]", "correct horse battery");
    expect(env.v).toBe(1);
    expect(env.kdf).toEqual({ name: "PBKDF2", hash: "SHA-256", iterations: PBKDF2_ITERATIONS });
    expect(fromBase64(env.salt)).toHaveLength(16);
    expect(fromBase64(env.iv)).toHaveLength(12);
    expect(JSON.stringify(env)).not.toContain("Kowalski");
    expect(new TextDecoder().decode(await decrypt(env, "correct horse battery"))).toBe(
      "Jan Kowalski -> [PERSON_NAME_1]",
    );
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

describe("restoration key export", () => {
  it("exports plain and encrypted key files for the collection", async () => {
    const p = await createProject("Example");
    const text = async (passphrase?: string) =>
      new TextDecoder().decode((await seal(await keyFileJson(p.id), passphrase)).bytes);
    const plain = JSON.parse(await text());
    expect(plain.kind).toBe("pseudoano.key");
    expect(plain.data.mappings).toEqual([]);
    await expect(text("short")).rejects.toThrow(/at least 8/);
    const encrypted = JSON.parse(await text("a long passphrase"));
    expect(isEnvelope(encrypted)).toBe(true);
    const decoded = JSON.parse(new TextDecoder().decode(await decrypt(encrypted, "a long passphrase")));
    expect(decoded.data.mappings).toEqual(plain.data.mappings);
  });
});
