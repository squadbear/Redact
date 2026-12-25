import { promptQuote } from "./guide-example.mjs";
import { screenshot } from "./guide-screenshot.mjs";

const files = "/site/walkthrough/";

function download(file, label) {
  return `<a href="${files}${file}" download>${label}</a>`;
}

export const hostedAgentGuide = {
  slug: "review-documents-with-a-hosted-ai-agent",
  related: ["restore-names-in-ai-responses", "redact-documents-before-using-ai"],
  title: "Review two documents in ChatGPT, Claude or Gemini",
  description:
    "Review two redacted files in ChatGPT, Claude or Gemini and restore the names in Redact. Follow the text samples or use your own PDF or Word documents.",
  topic: "AI document review",
  image: files + "review-documents.webp",
  hasScreenshots: true,
  readingTime: "3 min read",
  intro:
    "Your client allows you to share two contract clauses with an approved AI provider once you remove the names. Use Redact in your browser to prepare both excerpts, ask what changed in a new chat, then put the names back in the answer on your device.",
  sections: [
    {
      id: "sample-documents",
      heading: "Start with the question, then choose the excerpts",
      html: `<p>The project manager wants to know whether moving the draft deadline also moves the editor’s feedback window. Two clauses answer that question. Download ${download("Agreement.txt", "the agreement excerpt")} and ${download("Amendment.txt", "the amendment excerpt")} to follow along. Both use fictional names.</p>
        <ul><li><strong>Agreement, clause 3.</strong> Robin Ellis must send the draft to Mika Hart by 12 June. Mika has five working days from receipt to return comments.</li>
        <li><strong>Amendment, clause 1.</strong> Delivery moves to 19 June. The other terms of clause 3 stay in force.</li></ul>
        <p>The examples are plain text. You can also work with PDF or Word (DOCX) files. Check which provider and material your agreement permits, and make working copies of just the passages needed for your question.</p>`,
    },
    {
      id: "review-the-names",
      heading: "Keep each person recognizable across both files",
      html: `<p><a href="/app/">Open Redact in your browser</a> and drag both excerpts into the same empty collection. If you already have documents open, choose <strong>New collection</strong> first. In <strong>Highlights</strong>, check each mention of Robin Ellis and Mika Hart. Select any missed name and mark it as a person name. For your own material, also check client references, project names and details that could identify someone in context.</p>
        <p>Switch to <strong>Preview</strong>. Robin should have the same placeholder in both files, and Mika should have a different one. Check that the dates and feedback period are readable. If a deadline was marked, select it in Highlights and choose <strong>Not PII</strong> for that occurrence when the date is approved for sharing.</p>
        ${screenshot("review-documents.webp", 1920, 472, "The amendment preview uses numbered placeholders. The Entities panel shows the corresponding names in both documents.", "In this collection Robin is [PERSON_NAME_1] and Mika is [PERSON_NAME_2]. The name mapping stays in Redact. Select a screenshot to enlarge it.")}`,
    },
    {
      id: "export-files-and-key",
      heading: "Export only the copies your agent may read",
      html: `<p>Open <strong>Export</strong>, select both files and choose <strong>Indexed</strong> under <strong>Replacement</strong>. For a PDF, choose <strong>Replacement text</strong> so each placeholder appears on the page. For a Word file, leave <strong>Accept tracked changes</strong> and <strong>Remove comments</strong> on.</p>
        <p>If you’ll restore the reply in the same collection, leave <strong>Key file</strong> set to <strong>None</strong>. To restore it later in any browser, choose <strong>CSV</strong> or <strong>JSON</strong>. This walkthrough uses CSV. Turn off <strong>Report</strong> and export.</p>
        ${screenshot("export-reviewed-copies.webp", 1140, 1287, "Export dialog with both excerpts selected, Indexed replacement, Report turned off and CSV key selected.", "The ZIP holds two reviewed documents and a private key. Move the key into a separate folder before opening your chat.")}
        <p>Unzip the download and inspect <code>Agreement.anon.txt</code> and <code>Amendment.anon.txt</code>. Search both for “Ellis” and “Hart”, then read them once for context. These two copies are the files to attach.</p>`,
    },
    {
      id: "send-to-agent",
      heading: "Attach the two files in a new chat",
      html: `<p>Start a new chat in a service your agreement permits, such as ChatGPT, Claude or Gemini. Drag the two reviewed exports into the message box, or use the attachment button. Here they’re <code>Agreement.anon.txt</code> and <code>Amendment.anon.txt</code>. If you exported a PDF or Word document, attach the reviewed <code>.anon.pdf</code> or <code>.anon.docx</code> copy.</p>
        <p>Type your question alongside the attachments. You can use this one.</p>
        ${promptQuote("Who sends the draft to whom? What deadline changed, and when are comments due? Answer in two bullets, cite the clauses, and keep the placeholders exactly as written.")}
        <p>Before sending, check the two attachment names. Both should be the reviewed copies.</p>
        <details class="guide-disclosure"><summary>Already using Codex or Claude Code?</summary>
          <p>Put just the two reviewed exports in the folder you open with your agent. Keep the originals and private key outside its reach. Type <code>@</code> to select each reviewed copy and ask your question in the same message.</p>
          ${promptQuote("Compare <code>@Agreement.anon.txt</code> and <code>@Amendment.anon.txt</code>. Which deadline changed, and when are comments due? Cite both clauses and keep the placeholders exactly as written.")}
          <p>You can also <a href="/guides/redact-documents-from-your-terminal/#claude-code">start a review in Claude Code with the /redact skill</a>.</p></details>`,
    },
    {
      id: "restore-the-reply",
      heading: "Bring the reply back to Redact",
      html: `<p>Here’s what ChatGPT returned for the two sample files. Check the answer against the clauses, then copy both bullets with the placeholders intact.</p>
        ${screenshot("web-chat-reply.webp", 778, 137, "ChatGPT’s reply keeps both names as placeholders and cites the agreement and amendment in each bullet.", "Clause 1 of the amendment moves delivery from 12 June to 19 June. Clause 3 of the agreement still gives the editor five working days from receipt.")}
        <details class="guide-disclosure"><summary>Read the reply as text</summary>
          <ul><li><code>[PERSON_NAME_1]</code> (the consultant) sends the draft report to <code>[PERSON_NAME_2]</code> (the editor). The amendment moved the delivery deadline from <strong>12 June to 19 June</strong> (Agreement, clause 3 and Amendment, clause 1).</li>
          <li><code>[PERSON_NAME_2]</code> must return comments <strong>within five working days after receiving the draft</strong>. The amendment leaves this deadline unchanged (Agreement, clause 3 and Amendment, clause 1).</li></ul></details>
        <p>In <a href="/app/">Redact</a>, <strong>Restore agent reply</strong> gives you two ways to look up the names.</p>
        <ul><li><strong>Current collection.</strong> Choose the collection that produced the two files so Redact can look up its placeholders.</li>
        <li><strong>Key file.</strong> Open the dialog in any workspace, choose <strong>Key file</strong> and select <code>restoration-key.csv</code> from the ZIP, or the JSON key if you chose that format. Enter the passphrase if you set one.</li></ul>
        <p>Paste both bullets and choose <strong>Restore original details</strong>. Three mentions resolve to two people. If the agent changed a placeholder, check it against the source before assigning a name.</p>
        ${screenshot("restore-reply.webp", 1140, 981, "Restore agent reply with Key file selected and the CSV restoring Robin Ellis and Mika Hart in ChatGPT’s two bullets.", "The CSV restores all three name mentions in a fresh workspace. Both clause references and the bold deadline text stay in place.")}
        <p>Copy the restored text into your internal handover. Keep any follow-up with the hosted agent in placeholders so the named answer stays with your team.</p>`,
    },
  ],
};
