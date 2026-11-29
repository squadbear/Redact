const files = "/site/walkthrough/";

function download(file, label) {
  return `<a href="${files}${file}" download>${label}</a>`;
}

function screenshot(file, width, height, alt, caption) {
  return `<figure><button class="guide-screenshot" type="button" disabled aria-label="Enlarge screenshot. ${alt}" aria-haspopup="dialog" aria-controls="screenshot-viewer"><img src="${files}${file}" width="${width}" height="${height}" loading="lazy" decoding="async" alt="${alt}"></button><figcaption>${caption}</figcaption></figure>`;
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
    "Your client allows an approved AI provider to review selected clauses with the names removed. Keep the signed originals on your device, attach the two reviewed excerpts in a new chat, then bring the answer back to Redact to restore the names.",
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
      html: `<p><a href="/app/">Open Redact</a>, choose <strong>New collection</strong> in the collection switcher, and add both excerpts. In <strong>Highlights</strong>, check each mention of Robin Ellis and Mika Hart. Select any missed name and mark it as a person name. For your own material, also check client references, project names and details that could identify someone in context.</p>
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
        <blockquote><p>Who sends the draft to whom? What deadline changed, and when are comments due? Answer in two bullets, cite the clauses, and keep the placeholders exactly as written.</p></blockquote>
        ${screenshot("web-chat-chatgpt.webp", 778, 281, "ChatGPT draft with the agreement and amendment attached above the question about deadlines.", "Check that both reviewed copies appear above your question before you send it.")}
        <details class="guide-disclosure"><summary>Already using Codex or Claude Code?</summary>
          <p>Open a session in a workspace containing only the reviewed exports. Type <code>@</code> and select each file by name, then ask your question in the same message.</p>
          <blockquote><p>Compare <code>@Agreement.anon.txt</code> and <code>@Amendment.anon.txt</code>. Which deadline changed, and when are comments due? Cite both clauses and keep the placeholders exactly as written.</p></blockquote></details>`,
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
        <ul><li><strong>Current collection.</strong> Start in the collection that produced the two files. Open the dialog and choose <strong>Indexed placeholders</strong> to match this export.</li>
        <li><strong>Key file.</strong> Open the dialog in any workspace, choose <strong>Key file</strong> and select <code>pseudonymization-key.csv</code> from the ZIP, or the JSON key if you chose that format. Enter the passphrase if you set one.</li></ul>
        <p>Paste both bullets and choose <strong>Restore original details</strong>. Three mentions resolve to two people. If the agent changed a placeholder, check it against the source before assigning a name.</p>
        ${screenshot("restore-reply.webp", 1140, 1122, "Restore agent reply with Key file selected and the CSV restoring Robin Ellis and Mika Hart in ChatGPT’s two bullets.", "The CSV restores all three name mentions in a fresh workspace. Both clause references and the bold deadline text stay in place.")}
        <p>Copy the restored text into your internal handover. Keep any follow-up with the hosted agent in placeholders so the named answer stays with your team.</p>`,
    },
  ],
};
