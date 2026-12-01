# SquadBear Redact

Review documents on your own computer before an AI sees them. Redact finds names, addresses, IDs and similar details. You check them in your browser and approve copies in which they are replaced by placeholders. Later you paste the AI's answer back and read it with the real details restored. Documents, the model and the restore data stay on this computer.

Use Node.js 22.13 or later. Run it with `npx @squadbear/redact`, or install it with `npm install --global @squadbear/redact` to use the shorter `redact` command anywhere. From a checkout of the repository, build with `pnpm run build:local` and run `npx ./packages/redact`.

```sh
redact                          # open Redact: drop files, review, restore replies
redact files Agreement.docx     # review files; approved copies go to .redact/<id>/
redact open REQUEST_ID reply.md # show an AI reply with the original details restored
redact skill                    # add the /redact skill for Claude Code to this project
```

## Review files

`redact` opens the dashboard in your browser. Drop or choose files, review the highlights, then select **Export files**. Without file arguments it works like the hosted app and downloads a ZIP. It keeps running until you close the tab or press Ctrl-C.

`redact files [FILE ...]` opens the same review with those files loaded. You can add more in the browser, or pass no paths and choose them all there. **Approve and save files** writes the reviewed copies (`Source-01.docx`, `Source-02.pdf`, …) to a new folder, `.redact/<request ID>/` in the current directory, and prints its absolute path on stdout. The first time, Redact also writes `.redact/.gitignore` so reviewed copies and replies stay out of Git. Use `--out DIR` to save in a new folder of your choice instead.

In a terminal, the tab stays open after approval so you can paste a reply. With `--close`, which the agent skill uses, and whenever stdout is a pipe, the command exits once the files are saved. Exit code 0 means the copies are ready. Any other code means the review was cancelled or failed.

When you approve PDFs, the folder also contains one `Reviewed.md` for all of them. Read it to find a full placeholder in its sentence. Each section gives the approved filename and page so you can check the layout in the PDF. Pages without reviewable text are marked in the Markdown. The library's file ZIP includes the same companion.

## Read a reply

Each approval prints a command for reading the AI's reply:

```sh
redact open REQUEST_ID .redact/REQUEST_ID/reply.md
```

This opens the saved review in your browser and shows the reply as Markdown with the original details restored. You can also switch to plain text, copy it, or paste another reply. The terminal shows only counts, never the restored text. That makes it safe for an agent to run the command for you. Without a reply file, `redact open REQUEST_ID` opens the saved review so you can paste one. Restoring works offline and keeps working after the originals have moved.

Placeholders such as `[PERSON_NAME_1]` are numbered per review, so restore a reply with the review it came from. Redact warns you, instead of guessing, when part of a reply can't be restored:

- placeholders this review doesn't have, for example ones the AI changed;
- matches that fit more than one original.

Links in a restored reply are shown as text with their address, not as clickable links, so one click can't send restored details to a website. Placeholders that a Markdown converter escaped, such as `\[PERSON\_NAME\_1\]`, are restored normally.

## Use Redact with an agent

`redact skill` writes `.claude/skills/redact/SKILL.md` into the current project. The skill uses the command you ran it with, for example `redact` or `npx …`. Claude Code then uses Redact when you ask it to work with documents containing personal data, or when you type `/redact`. For Codex, Cursor and other agents, copy the skill's instructions (everything below its `---` header) into `AGENTS.md`.

The flow:

1. The agent runs `redact files --close "Agreement.docx" …` with the paths you gave it, in the background. You review the files in your browser and approve.
2. The agent reads the approved copies in the printed folder, using `Reviewed.md` for PDF text and the matching PDFs for layout.
3. The agent writes its answer to `reply.md` in that folder, keeping the placeholders.
4. You read the answer with `redact open ID …/reply.md`, which the agent can give you or run.

What this protects, and what it doesn't:

- It protects what the agent sees: the agent works from copies you approved.
- It doesn't stop an agent that runs with your account's permissions from opening the originals or Redact's data folder. The skill tells it not to. For a hard boundary, run `redact files …` yourself, outside the agent's sandbox, and give the sandboxed agent only the printed `.redact/<id>/` folder. Keep the originals and Redact's data folder out of the agent's reach.
- Detection can miss details, especially usernames, passwords, keys and lone first names. Check the highlights before approving.

## Model and data

Starting a review provisions the baseline q8 model, tokenizer and configuration (343 MB on a fresh installation). Auto uses cached fp16 on a compatible GPU and otherwise uses the baseline. Optional variants are downloaded from **Model settings**: fp16 (616 MB) or q4f16 (174 MB). Files are verified against pinned hashes and cached, on macOS in `~/Library/Caches/SquadBear Redact/models/<revision>/`. Redact checks the input files before any download, so a wrong path fails right away.

`REDACT_MODEL_DIR` points to a local copy of the pinned model for offline setup, and `REDACT_CACHE_DIR` moves the download cache. `REDACT_DATA_DIR` moves the private application data directory, which holds the approved text, the restore mappings and remembered identities. Keep that directory under your own account's control. With `--no-open`, Redact prints the private local link for you to open in your own browser.

## JavaScript API

```js
import { prepare, restore } from "@squadbear/redact";

const { requestId, text } = await prepare({ files: ["Agreement.txt"] });
// Send only the approved text using your chosen workflow.
const result = await restore({ requestId, reply: aiReply });
```

`prepare({ outDir: "./reviewed" })` saves native copies and returns `outputDirectory`. `prepare({ out: "reviewed.zip" })` saves an archive. `restore()` returns the restored text to your program, together with counts of restored, unknown and ambiguous placeholders.

The open-source license and notices ship in `dist/LICENSE`, `dist/NOTICE` and the browser build's third-party notices.
