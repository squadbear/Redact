import { chmod, copyFile, mkdir, readdir, unlink } from "node:fs/promises";
import { resolve } from "node:path";
import { rolldown } from "rolldown";

const root = import.meta.dirname;
const out = resolve(root, "dist");
await mkdir(out, { recursive: true });
const bundle = await rolldown({
  input: { cli: resolve(root, "src/cli.mjs"), index: resolve(root, "src/index.mjs") },
  platform: "node",
  external: [/^node:/],
});
try {
  const { output } = await bundle.write({
    dir: out,
    format: "esm",
    entryFileNames: "[name].mjs",
    chunkFileNames: "shared-[name].mjs",
  });
  const generated = new Set(output.map((chunk) => chunk.fileName));
  for (const name of await readdir(out)) {
    if (/^shared-[\w-]+\.mjs$/.test(name) && !generated.has(name)) await unlink(resolve(out, name));
  }
} finally {
  await bundle.close();
}
await chmod(resolve(out, "cli.mjs"), 0o755);
await copyFile(resolve(root, "src/index.d.ts"), resolve(out, "index.d.ts"));
for (const name of ["LICENSE", "NOTICE"]) await copyFile(resolve(root, "../..", name), resolve(out, name));
