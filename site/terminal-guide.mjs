import { screenshot } from "./guide-screenshot.mjs";

export const terminalGuide = {
  slug: "redact-documents-from-your-terminal",
  related: ["review-documents-with-a-hosted-ai-agent", "redact-documents-before-using-ai"],
  title: "Redact documents from your terminal",
  description:
    "Use npx to save two pseudonymized documents for an AI agent. Review the copies, ask the agent what changed and restore names in its answer on your computer.",
  topic: "Terminal and Claude Code",
  hasScreenshots: true,
  readingTime: "3 min read",
  action: {
    title: "Redact command reference",
    label: "View on npm",
    href: "https://www.npmjs.com/package/@squadbear/redact",
  },
  intro:
    "An amendment moves a delivery date. Give your agent enough context to explain the change while keeping the people’s names on your computer. You’ll save two reviewed copies, ask the agent to compare them and put the names back in its answer.",
  sections: [
    {
      id: "start-redact",
      heading: "Open a review and add both documents",
      html: `<p>Download the fictional <a href="/site/walkthrough/Agreement.txt" download>Agreement.txt</a> and <a href="/site/walkthrough/Amendment.txt" download>Amendment.txt</a>. With Node.js 22.13 or later installed, run this command in your terminal.</p>
        <pre><code>npx @squadbear/redact files</code></pre>
        <p>Redact opens a local review in your browser. Add the agreement first, then its amendment to the same review. The first review downloads a 343 MB detection model and caches it for later.</p>`,
    },
    {
      id: "review-and-share",
      heading: "Approve and save the pseudonymized copies",
      html: `<p>Check the highlights in both documents. Each mention of Robin Ellis should use the same placeholder, and Mika Hart should have a different one. Keep 12 June, 19 June and the five working days visible so the agent can compare the deadlines.</p>
        <p>Choose <strong>Export files</strong>. The dialog pairs each original with its export name. Select <strong>Approve and save files</strong>. Redact creates a new folder for this review and prints its path in your terminal.</p>
        ${screenshot("terminal-save-files.webp", 1440, 419, "Export dialog pairing Agreement.txt with Source-01.txt and Amendment.txt with Source-02.txt, with the Approve and save files button below.", "The agent sees the export names listed in bold. Redact keeps the originals on your computer.")}
        <p>Open that folder. <code>Source-01.txt</code> is the agreement and <code>Source-02.txt</code> is the amendment. Search both copies for “Ellis” and “Hart” and check the dates before sharing them.</p>`,
    },
    {
      id: "ask-your-agent",
      heading: "Ask your agent to compare the approved files",
      html: `<p>Open the folder printed by Redact as your agent’s workspace. Give it access only to the approved copies. Keep your originals and Redact’s private data folder outside that workspace.</p>
        <pre><code>Compare Source-01.txt and Source-02.txt. Who sends the draft to whom, which deadline changed, and when are comments due? Cite the clauses and keep each placeholder exactly as written. Save your answer as reply.md.</code></pre>`,
    },
    {
      id: "restore-the-reply",
      heading: "Restore the names using the saved review",
      html: `<p>Once the agent saves <code>reply.md</code>, run the command Redact printed after approval. It opens that reply in your browser and uses the saved review on this computer to restore the names.</p>
        <p>If you already have the reply on your clipboard, choose <strong>Paste AI reply</strong> on the <strong>Review saved</strong> screen, paste it and select <strong>Restore original details</strong>.</p>
        <p>Check the result against the clauses. Robin Ellis sends the draft to Mika Hart by <strong>19 June</strong>, seven days later than the original date. Mika still has <strong>five working days after receipt</strong> to return comments.</p>`,
    },
    {
      id: "claude-code",
      heading: "Use /redact in Claude Code",
      html: `<p>If you already work in Claude Code, you can start the review from a conversation. With Node.js 22.13 or later, run this once from your project directory to install its Redact skill.</p>
        <pre><code>npx @squadbear/redact skill</code></pre>
        <p>Open Claude Code in that project and enter your request.</p>
        <pre><code>/redact Compare the two documents I select. Which deadline changed?</code></pre>
        <p>Choose the originals in the Redact browser window. Once you approve the copies, the skill directs Claude to read them and save its answer as <code>reply.md</code>. Open the local review using the command Claude gives you to read the answer with the names restored.</p>
        <p>The skill uses Claude Code’s existing file permissions. If the originals must stay outside its reach, run the review yourself and give Claude a workspace containing only the approved copies. Keep Redact’s private data folder outside that workspace too.</p>`,
    },
  ],
};
