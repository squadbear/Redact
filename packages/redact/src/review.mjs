import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { checkDestination, maxDraftBytes, readSource, readText, writeNewFile } from "./files.mjs";
import { provisionModels } from "./models.mjs";
import { startReview } from "./server.mjs";
import { newRequest, openStore } from "./store.mjs";

async function openUrl(url) {
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "rundll32.exe" : "xdg-open";
  const args = process.platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url];
  return new Promise((ok, fail) => {
    const p = spawn(command, args, { stdio: "ignore", windowsHide: true, detached: true });
    p.once("error", fail);
    p.once("exit", (code) => (code === 0 ? ok() : fail(new Error("Browser launch failed."))));
    p.unref();
  });
}

export async function review(options, mode) {
  const {
    files = [],
    question = "",
    questionFile,
    collection,
    out,
    outDir,
    signal,
    dataDirectory,
    openBrowser = true,
    onReady,
    keepOpen = false,
    initialRequestId,
    reply,
    onApproved,
    log = (s) => process.stderr.write(s),
  } = options;
  if (!Array.isArray(files) || files.some((path) => typeof path !== "string"))
    throw new TypeError("files must contain local file paths.");
  if (typeof question !== "string" || (question && questionFile))
    throw new Error("Choose a question or a question file.");
  if (files.filter((f) => f === "-").length + Number(questionFile === "-") > 1)
    throw new Error("Only one input can read stdin.");
  if (
    outDir !== undefined &&
    ((typeof outDir !== "string" && typeof outDir !== "function") || !outDir || out !== undefined)
  )
    throw new Error("Choose exactly one destination: out for a file or outDir for a new directory.");
  if (reply !== undefined && typeof reply !== "string") throw new TypeError("reply must be a string.");
  const uiDir = join(import.meta.dirname, "ui");
  await access(join(uiDir, "app", "index.html")).catch(() => {
    throw new Error(
      "This installation is missing its browser assets. Rebuild with pnpm run build:local or reinstall the package.",
    );
  });
  // Read every input before the first-run model download, so a wrong path or format fails in seconds.
  const inputs = [];
  let remaining = maxDraftBytes;
  for (const path of files) {
    signal?.throwIfAborted();
    const input = await readSource(path, { remaining, signal });
    inputs.push(input);
    remaining -= input.bytes.length;
  }
  const prompt = questionFile ? await readText(questionFile, { signal }) : question;
  const draft = newRequest();
  const outputDirectory =
    typeof outDir === "function" ? resolve(outDir(draft.requestId)) : outDir ? resolve(outDir) : undefined;
  if (out || outputDirectory) await checkDestination(out || outputDirectory);
  signal?.throwIfAborted();
  const setupModels = (variant) => provisionModels({ variant, log, signal });
  const modelDir = mode === "prepare" ? await setupModels() : undefined;
  signal?.throwIfAborted();
  const store = openStore(dataDirectory);
  let server;
  async function deliver(approved, approvalMode) {
    if (approvalMode === "prepare" && out) {
      try {
        await writeNewFile(out, approved.archive ?? approved.text);
      } catch {
        throw new Error(
          approved.archive
            ? `Could not create the ZIP. ${keepOpen ? "Reopen the saved review to export again." : "Use Download ZIP in the review tab."} Restore reference: ${approved.requestId}.`
            : `Could not create the output file. Reopen the saved review with redact open ${approved.requestId}.`,
        );
      }
    }
    const result = {
      requestId: approved.requestId,
      text: approved.text,
      ...(approved.outputDirectory ? { outputDirectory: approved.outputDirectory } : {}),
    };
    log(`Saved request ${approved.requestId}\n`);
    await onApproved?.(result, approvalMode);
    return result;
  }
  try {
    const request = {
      ...draft,
      ...(initialRequestId ? { savedRequestId: store.get(initialRequestId).requestId } : {}),
      ...(initialRequestId && reply !== undefined ? { reply } : {}),
      files: inputs,
      question: prompt,
      collection: collection ? store.collection(collection) : undefined,
    };
    server = await startReview({
      uiDir,
      modelDir,
      setupModels,
      store,
      request,
      signal,
      mode,
      keepOpen,
      onApproved: deliver,
      outputName: out || outputDirectory ? basename(out || outputDirectory) : undefined,
      outputDirectory,
    });
    if (onReady) await onReady(server.url);
    else if (!openBrowser) log(`Open this private local link (Ctrl-C to quit):\n${server.url}\n`);
    else if (mode === "prepare") log("Opening Redact in your browser. Waiting for your review.\n");
    else log("Redact is open in your browser. It stops when you close the tab, or press Ctrl-C.\n");
    // Some desktop openers keep running for the lifetime of the tab. Approval can finish first.
    const approved = openBrowser
      ? await Promise.race([
          server.result,
          openUrl(server.url)
            .catch(() => {
              if (!onReady)
                throw new Error(
                  "Could not open the browser. Run Redact with --no-open in your own terminal to get the private link.",
                );
            })
            .then(() => server.result),
        ])
      : await server.result;
    return keepOpen ? approved : await deliver(approved, "prepare");
  } finally {
    await server?.close();
    store.close();
  }
}
