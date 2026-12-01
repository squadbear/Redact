export const agentInstructions = `# SquadBear Redact for agents

Redact lets a person review documents on their device and give an agent copies with personal details replaced by placeholders. The agent works on the approved copies. The person restores names locally when they read the answer.

## Start a local review

On the computer holding the originals, run this command with Node.js 22.13 or later.

\`\`\`sh
npx @squadbear/redact files
\`\`\`

1. In the browser window Redact opens, the person adds related PDF, DOCX, TXT or Markdown files to one review. They check the highlighted details and the replacements in each document.
2. The person chooses **Export files**, then **Approve and save files**. Wait for the terminal to print the absolute path of the new folder. If the review is cancelled, stop and ask the person how to proceed.
3. Give the agent access only to that folder. Keep the originals and Redact’s private data directory outside the agent’s workspace.

## Read the approved files and answer

- Read the numbered files in the printed folder, for example \`Source-01.txt\` and \`Source-02.docx\`. When the review includes PDFs, \`Reviewed.md\` contains their approved text by filename and page. Use the matching PDF for layout and count each document once.
- Keep each placeholder exactly as it appears, brackets included, for example \`[PERSON_NAME_1]\`. If an approved copy still reveals a personal detail that looks unintended, flag its location to the person without repeating the detail.
- Save the answer as \`reply.md\` in the same folder. Keep the placeholders in that file for follow-up questions.

For two approved contract excerpts, the person might ask this question.

> Compare Source-01.txt and Source-02.txt. Which delivery deadline changed, and when are comments due? Cite the clauses. Keep the placeholders exactly as written and save your answer as reply.md.

## Read the answer with names restored

On the same computer, the person runs the restore command Redact printed after approval. It calls \`npx @squadbear/redact open\` with the matching review ID and the path to \`reply.md\`. The named answer appears in their browser. They can also choose **Paste AI reply** in the saved review, paste the response and select **Restore original details**.

## Use the browser app with a chat assistant

The person can [open the web app](https://redact.squadbear.com/app/), add both files to one collection and export reviewed copies with **Indexed** replacements. Attach only those copies to the chat. To restore the reply, paste it into **Restore agent reply** and choose **Current collection** or load the exported CSV or JSON **Key file**. Keep that key on the person’s device.

## Optional Claude Code skill

From the intended Claude Code project, install the skill once.

\`\`\`sh
npx @squadbear/redact skill
\`\`\`

In Claude Code, enter \`/redact Compare the two documents I select. Which deadline changed?\` The person selects and approves the originals in Redact. The skill uses Claude Code’s existing file permissions. For a workspace restricted to approved copies, have the person run the local review first and give the agent just the printed folder.

## Walkthroughs

- [Review two documents from the terminal](https://redact.squadbear.com/guides/redact-documents-from-your-terminal/index.md)
- [Use approved files in an AI chat](https://redact.squadbear.com/guides/review-documents-with-a-hosted-ai-agent/index.md)
- [Browse the documentation index](https://redact.squadbear.com/llms.txt)
`;
