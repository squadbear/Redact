#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { basename, delimiter, dirname, join, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { readText, reserveRequestDirectory } from "./files.mjs";
import { review } from "./review.mjs";
import { installSkill } from "./skill.mjs";
import { openStore } from "./store.mjs";

const usage = `SquadBear Redact: review documents on this computer before an AI sees them.

  redact                      Open Redact in your browser. Drop files, review them, restore replies.
  redact files [FILE ...]     Review files. Approved copies go to .redact/<id>/ and the path is printed.
  redact open ID [REPLY]      Open a saved review. With a reply file, show it with the original details.
  redact skill                Add the /redact skill for Claude Code to this project.

Options:
  --out DIR    Save the approved copies of files in DIR, a new folder, instead of .redact/<id>/.
  --close      Exit as soon as the copies of files are saved (for agents and scripts).
  --no-open    Print the private link instead of opening your browser.
  --help, --version

Redact reads PDF, DOCX, TXT and Markdown files. The first review downloads a verified 343 MB model.
REDACT_DATA_DIR, REDACT_CACHE_DIR and REDACT_MODEL_DIR change where Redact keeps its data.
`;

async function emit(text) {
  await new Promise((ok, fail) => process.stdout.write(text, (err) => (err ? fail(err) : ok())));
}

const quote = (value) =>
  /^[\w./:@=-]+$/.test(value)
    ? value
    : "'" + value.replaceAll("'", process.platform === "win32" ? "''" : "'\\''") + "'";

// Print an invocation that can be pasted back into the same terminal, including from npx or an unpublished checkout.
function launcherCommand() {
  const bin = process.argv[1];
  if (
    process.env.npm_command !== "exec" &&
    basename(bin) === "redact" &&
    process.env.PATH?.split(delimiter).includes(dirname(bin))
  )
    return "redact";
  const pkgDir = resolve(import.meta.dirname, "..");
  if (pkgDir.split(sep).includes("_npx")) {
    // npx --package SPEC exports SPEC to its children. Trust it only for the copy npx itself installed.
    const spec = process.env.npm_command === "exec" ? process.env.npm_config_package : undefined;
    return spec && !/[\r\n]/.test(spec) ? `npx --yes --package ${quote(spec)} redact` : "npx --yes @squadbear/redact";
  }
  // Absolute, so the command still works from another folder, in the skill file and in an agent's shell.
  return `npx ${quote(pkgDir.split(sep).join("/"))}`;
}

// Counts only: the restored text itself is shown in the browser and never written to the terminal.
function describeRestore({ restored, unmapped, ambiguous }) {
  const parts = [`${restored} placeholder${restored === 1 ? "" : "s"} restored`];
  if (unmapped) parts.push(`${unmapped} not from this review`);
  if (ambiguous) parts.push(`${ambiguous} ambiguous`);
  const warning = unmapped || ambiguous ? " The browser lists what was left as written." : "";
  return `${parts.join(", ")}.${warning}\n`;
}

async function main(args) {
  if (args.length === 1 && args[0] === "--version") {
    const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
    return emit(manifest.version + "\n");
  }
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      out: { type: "string" },
      "no-open": { type: "boolean" },
      close: { type: "boolean" },
      // Not in help. --out-dir and --collection are accepted for earlier scripts. --keep-open keeps the tab open
      // even when stdout is a pipe (the localhost tests use it).
      "out-dir": { type: "string" },
      collection: { type: "string" },
      "keep-open": { type: "boolean" },
    },
  });
  if (values.help) return emit(usage);
  const [command = "dashboard", ...paths] = positionals;
  const allowed = {
    files: ["out", "out-dir", "collection", "no-open", "close", "keep-open"],
    dashboard: ["no-open"],
    open: ["no-open"],
    skill: [],
  };
  if (!Object.hasOwn(allowed, command))
    throw new Error(`Unknown command ${JSON.stringify(command)}. To review files, run: redact files FILE ...`);
  for (const [key, value] of Object.entries(values)) {
    if (!allowed[command].includes(key)) throw new Error(`--${key} is unavailable for ${command}.`);
    if (value === "") throw new Error(`--${key} needs a nonempty value.`);
  }
  if (command === "skill") {
    if (paths.length) throw new Error("Use redact skill with no arguments.");
    const path = await installSkill(process.cwd(), launcherCommand());
    process.stderr.write(
      `Added the /redact skill: ${path}\nFor other agents, copy its instructions (below the --- header) into AGENTS.md.\n`,
    );
    return;
  }
  if (command === "dashboard" && paths.length) throw new Error("To review files, run: redact files FILE ...");
  if (command === "open" && (paths.length < 1 || paths.length > 2 || !paths[0]))
    throw new Error("Use redact open ID, or redact open ID REPLY to show a reply with the original details.");
  if (values.out && values["out-dir"]) throw new Error("Choose either --out or --out-dir.");
  if (values.close && values["keep-open"]) throw new Error("Choose either --close or --keep-open.");

  const cli = launcherCommand();
  let reply;
  if (command === "open") {
    const store = openStore();
    try {
      try {
        store.get(paths[0]);
      } catch (err) {
        if (err.code === "NOT_FOUND")
          throw new Error(`No saved review has the ID ${paths[0]}. Run redact to list them.`);
        throw err;
      }
      if (paths[1]) {
        reply = await readText(paths[1]);
        process.stderr.write(describeRestore(store.restore(paths[0], reply)));
      }
    } finally {
      store.close();
    }
  }
  const preparing = command === "files";
  const keepOpen =
    values["keep-open"] ?? (preparing && !values.close && !!process.stdin.isTTY && !!process.stdout.isTTY);
  const out = values.out ?? values["out-dir"];
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  try {
    await review(
      {
        files: preparing ? paths : [],
        collection: values.collection,
        outDir: preparing ? (out ?? ((requestId) => reserveRequestDirectory(process.cwd(), requestId))) : undefined,
        keepOpen,
        initialRequestId: command === "open" ? paths[0] : undefined,
        reply,
        async onApproved(result, mode) {
          if (mode === "prepare" && result.outputDirectory) await emit(result.outputDirectory + "\n");
          const reply = result.outputDirectory ? quote(join(result.outputDirectory, "reply.md")) : "reply.md";
          process.stderr.write(
            `Show an AI reply with the original details: ${cli} open ${result.requestId} ${reply}\n`,
          );
          if (mode === "prepare" && keepOpen)
            process.stderr.write("Redact stays open for your reply. Press Ctrl-C when finished.\n");
        },
        openBrowser: !values["no-open"],
        signal: stop.signal,
      },
      preparing ? "prepare" : "dashboard",
    );
  } catch (err) {
    if (err.code === "TAB_CLOSED") process.stderr.write("Redact stopped because its tab was closed.\n");
    else if (preparing || !stop.signal.aborted) throw err;
  } finally {
    // Ends work the session started, such as a model download still running when the tab went away.
    stop.abort();
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}

// node:sqlite still announces itself as experimental. Agents and people read stderr, so keep it to Redact's own lines.
const emitWarning = process.emitWarning;
process.emitWarning = function (warning, ...rest) {
  if (String(warning?.message ?? warning).startsWith("SQLite is an experimental feature")) return;
  return emitWarning.call(this, warning, ...rest);
};

// A broken consumer may close the pipe immediately after approval. The request is already durable.
process.stdout.on("error", () => {});
try {
  await main(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`redact: ${err.message}\n`);
  process.exitCode = 1;
}
