import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Agent instructions for the review → work → reveal flow. The body below the front matter also works as an AGENTS.md
 * section for Codex, Cursor and other agents. `command` is how this machine runs Redact (redact, npx …).
 */
function skillText(command) {
  return `---
name: redact
description: Remove personal details from documents before you read them, with SquadBear Redact running on this computer. Use when the user wants you to work with contracts, CVs, HR, medical, legal or other documents that contain personal data, or types /redact.
---

# Work with private documents through Redact

Redact runs on this computer. A person reviews each document in their browser and approves a copy in which names, addresses, IDs and similar details are replaced by placeholders such as \`[PERSON_NAME_1]\`. You work only with that approved copy.

Run Redact as: \`${command}\`

## Rules

- Never open, read, search, convert or copy the original documents, not even to check what they are. Passing their paths to Redact is fine.
- Never read Redact's private data folder or its database, and never try to work out what a placeholder stands for.
- Keep every placeholder exactly as written, brackets included, in everything you write. Do not shorten, translate, escape or reformat it.
- The reviewer can miss something. If the approved copy still shows a personal detail, avoid repeating it and mention it to the user.
- Let Redact open the browser itself. Never pass \`--no-open\`. If the browser can't open, ask the user to run the command.

## 1. Review

Run Redact with the paths the user gave you, each one quoted:

    ${command} files --close "Agreement.docx" "Annex 1.pdf"

With no paths, the user picks or drops the files in the browser. The command waits while the person reviews, which can take many minutes, so run it in the background (in Claude Code, set run_in_background) or without a timeout, and wait for it to finish. Start it only once.

- Exit code 0: stdout holds the absolute path of a new folder ending in \`.redact/<review ID>\`, with the approved copies (\`Source-01.pdf\`, \`Source-02.docx\`, …). The folder name is the review ID.
- Any other exit code: the review was cancelled or failed. Tell the user what Redact printed, and do not fall back to the originals.

## 2. Work

Read only the files in that folder. When \`Reviewed.md\` is present, read it for the PDFs. It groups text by approved filename and page and keeps placeholders in their sentences. Use the matching approved PDF for layout, tables, or pages the Markdown marks as omitted. Count each PDF once. For a \`.docx\` copy, convert it to text with a tool such as \`pandoc -t plain\`.

## 3. Answer

Write your answer in Markdown, keeping the placeholders, to \`reply.md\` in the same folder. The user reads it with the real details restored, in their browser only:

    ${command} open <review ID> <path to reply.md>

Give the user that exact command, or run it yourself in the background: it opens a local page and stops about ten minutes after the tab is closed. It prints only counts, never the restored text. If it reports placeholders "not from this review", check that you copied them exactly.
`;
}

/** Write .claude/skills/redact/SKILL.md under the project. An existing skill is left untouched. */
export async function installSkill(projectDirectory, command) {
  const dir = join(projectDirectory, ".claude", "skills", "redact");
  await mkdir(dir, { recursive: true });
  const path = join(dir, "SKILL.md");
  try {
    await writeFile(path, skillText(command), { flag: "wx" });
  } catch (err) {
    if (err.code === "EEXIST") throw new Error(`${path} already exists. Delete it to install the current version.`);
    throw err;
  }
  return path;
}
