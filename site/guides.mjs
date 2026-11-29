import { hostedAgentGuide } from "./hosted-agent-guide.mjs";

export const guides = [
  {
    slug: "how-to-redact-a-pdf",
    related: ["remove-personal-data-from-word-documents", "pseudonymization-vs-anonymization"],
    title: "How to redact a PDF in your browser",
    description:
      "Remove sensitive text from a PDF, cover signatures and scanned pages, and check the copy you plan to share.",
    topic: "PDF redaction",
    readingTime: "2 min read",
    intro:
      "A PDF can look ready to send while a client’s name is still selectable beneath a black rectangle. Here’s how to remove the text itself and check the downloaded file.",
    sections: [
      {
        id: "inspect-the-pages",
        heading: "Check what each page contains",
        html: `<p>Consider a signed agreement. The first three pages might contain selectable text, the fourth a scanned signature sheet, and the footer on every page a client reference. Each needs a different kind of attention.</p>
          <p>Add the PDF to Redact and let detection finish. Read the highlighted names, addresses and identifiers, then search for details you know appear in the document. A surname, part of an email address or the last few digits of a reference can reveal an occurrence with different spacing or punctuation.</p>`,
      },
      {
        id: "mark-text-and-images",
        heading: "Mark text, signatures and scans",
        html: `<p>Select any missed text in the viewer and mark it for replacement. For a handwritten signature, stamp, photograph or account number inside a screenshot, use <strong>Draw box</strong>. Zoom in far enough to cover the whole mark, including the end of a signature stroke.</p>
          <p>Redact flags scanned pages without a text layer. It does not run OCR on them. If the reader only needs the agreement terms, select <strong>Black out on export</strong> for the entire signature page. If part of a scan must stay readable, inspect the full page and draw boxes over individual details.</p>`,
      },
      {
        id: "choose-the-pdf-style",
        heading: "Choose how the PDF should read",
        html: `<p>In <strong>Export</strong>, select <strong>Black boxes</strong> to remove marked text and print a black box in its place. Select <strong>Replacement text</strong> with indexed placeholders if a reader needs to distinguish the two parties. Both act on the PDF content.</p>
          <p><strong>Rasterized pages</strong> turns the finished pages into images. This removes the searchable text layer and drops embedded picture metadata. It also means readers lose text selection and screen readers have no text layer to read.</p>`,
      },
      {
        id: "inspect-the-export",
        heading: "Open the file you will send",
        html: `<p>Read the export results. If the self-check finds an original value, return to the indicated document, correct the marks and export again. The check looks for values marked for removal. A detail nobody marked can still be present.</p>
          <p>Open the downloaded PDF in a separate viewer. Search for a known surname and reference, try copying text around a box, and inspect the signature page visually. Give the copy a neutral filename if the original included a client name.</p>`,
      },
    ],
  },
  hostedAgentGuide,
  {
    slug: "redact-documents-before-using-ai",
    related: [hostedAgentGuide.slug, "restore-names-in-ai-responses"],
    title: "How to redact documents before using AI",
    description:
      "Prepare a contract and amendment for ChatGPT or Claude with consistent placeholders, then restore the names in the answer locally.",
    topic: "AI workflows",
    readingTime: "3 min read",
    intro:
      "Suppose you want an AI assistant to compare a contract with an amendment. It needs to know which party gave notice and which party received it. Their real names, email addresses and signatures add little to that question.",
    sections: [
      {
        id: "choose-the-extract",
        heading: "Start with the question you want answered",
        html: `<p>Write the question first. For “Which notice period changed?”, the useful material might be the notice clause, its defined terms and one paragraph of the amendment. The bank details and signatures at the end can stay out of the conversation. If an excerpt is sufficient, prepare just that excerpt.</p>
          <p>Confirm that your organization permits this material and the intended use in the chosen AI service. A clause can reveal a confidential commercial term even after every person’s name has been removed.</p>`,
      },
      {
        id: "preserve-the-people",
        heading: "Use the same placeholder across files",
        html: `<p>Add the related files to one Redact collection and select <strong>Indexed</strong> for replacement. A person assigned <code>[PERSON_NAME_1]</code> can then be followed through the original agreement and the amendment. A different person gets a different token.</p>
          <p>Read a few mentions in context. Check that a surname used on its own belongs to the right signatory, especially when two people share it. Mark any missed aliases, case references or unique project names. Review the identifying details in the question you wrote, too.</p>`,
      },
      {
        id: "compare-two-clauses",
        heading: "A worked example with two signatories",
        html: `<p>In a fictional agreement, clause 8 reads “Robin Ellis must give Mika Hart written notice at least 30 days before renewal.” The amendment changes only the notice period. After reviewing the names, the excerpts you give the assistant could look like this.</p>
          <blockquote><p><strong>Agreement, clause 8</strong><br><code>[PERSON_NAME_1]</code> must give <code>[PERSON_NAME_2]</code> written notice at least 30 days before renewal.</p>
          <p><strong>Amendment, clause 2</strong><br>In clause 8, the notice period for <code>[PERSON_NAME_1]</code> to notify <code>[PERSON_NAME_2]</code> changes to 45 days.</p></blockquote>
          <p>A useful answer identifies a 15-day increase, names the responsible party by its token and cites amendment clause 2. If you replace both names with the same label, the deadline survives but the direction of the notice becomes ambiguous. A precise question often lets you leave entire pages out of the prompt.</p>`,
      },
      {
        id: "send-the-reviewed-excerpt",
        heading: "Give the assistant the reviewed copy",
        html: `<p>Choose <strong>Plain-text copies (.txt)</strong> in Export if the assistant only needs words. Open the result, read exactly what you will paste, and keep the bracketed tokens intact. Ask the assistant to preserve them in its answer.</p>
          <blockquote>Compare the notice clauses in these two excerpts. For each change, state which party must act, the deadline, and the clause that supports your answer. Keep the placeholders as written.</blockquote>
          <p>If you requested a key file, extract the reviewed document from the download before attaching it. The ZIP can contain the key alongside the document. Keep the key in a separate location under your control.</p>`,
      },
      {
        id: "read-the-answer",
        heading: "Resolve the names locally",
        html: `<p>Open <strong>Restore agent reply</strong> and paste the agent’s text or Markdown. Choose the original collection or the CSV or JSON key saved with the export. Restore the names, check which person must give notice, and copy the answer into your internal memo.</p>
          <p>Restoring a name does not verify the agent’s reasoning. Compare its deadline and clause references with the originals. For the complete workflow with sample files and a hosted agent, follow <a href="/guides/${hostedAgentGuide.slug}/">the two-document review walkthrough</a>.</p>`,
      },
    ],
  },
  {
    slug: "restore-names-in-ai-responses",
    related: [hostedAgentGuide.slug, "redact-documents-before-using-ai"],
    title: "How to restore names in an AI response",
    description:
      "Turn the placeholders in an agent’s reply back into names using the original Redact collection, or work with a private CSV or JSON key on your device.",
    topic: "AI workflows",
    readingTime: "3 min read",
    intro:
      "Your agent has compared an agreement with its amendment. The answer is useful, but it refers to [PERSON_NAME_1]. For an internal handover, you want the actual name and the same Markdown bullets the agent wrote. You can make that substitution in your browser.",
    sections: [
      {
        id: "choose-reversible-output",
        heading: "Choose reversible replacements before sharing",
        html: `<p>Add both files to one collection. Use <strong>Indexed</strong> for distinct tokens or <strong>Pseudonym</strong> for realistic stand-ins. For PDFs, choose <strong>Replacement text</strong> so those values appear in the copy the agent reads. A black box contains no name or unique token to bring back. A shared label such as <code>[PERSON_NAME]</code> cannot distinguish two people.</p>
          <p>Send the reviewed documents or excerpts and ask the agent to preserve the replacements exactly. Keep the original files and the optional key on your device. If you want to restore the reply after closing an incognito session, save a key with your export.</p>`,
      },
      {
        id: "restore-in-the-collection",
        heading: "Paste the reply into the matching collection",
        html: `<ol><li>Open the collection that produced the files. The token <code>[PERSON_NAME_1]</code> can refer to a different person in another collection.</li>
          <li>Choose <strong>Restore agent reply</strong> beside Export, or under <strong>More actions</strong> on a phone. Paste the answer as text or Markdown and choose <strong>Current collection</strong>. If you changed the replacement mode in the Export dialog, select that mode here too.</li>
          <li>Choose <strong>Restore original details</strong>. Review the result, especially any names the agent shortened, translated or rewrote. Copy the restored reply when it reads correctly.</li></ol>
          <blockquote><p><strong>Agent’s reply</strong><br><code>[PERSON_NAME_1]</code> must deliver the draft by 19 June. <code>[PERSON_NAME_2]</code> still has five working days to give feedback.</p>
          <p><strong>Internal copy</strong><br>Robin Ellis must deliver the draft by 19 June. Mika Hart still has five working days to give feedback.</p></blockquote>
          <p>This example uses made-up names. Redact looks up matching values in the selected collection and leaves unrecognized or ambiguous text as written. If you’ve edited the mappings since exporting the documents, use the key saved with that export. The restored copy contains the original details again.</p>`,
      },
      {
        id: "local-model",
        heading: "Restore the reply with an exported CSV or JSON key",
        html: `<p>In <strong>Export</strong>, include a key file when you create the document copies. Set a passphrase if you need an encrypted key. Unpack the download and store the key separately. It can include mappings for the whole collection, even when you export only a few files.</p>
          <p>In <a href="/app/">Redact</a>, open <strong>Restore agent reply</strong>, paste the reply and select <strong>Key file</strong>. Choose the CSV or JSON key from that same export. Enter its passphrase if prompted, then choose <strong>Restore original details</strong>. You can do this in a fresh browser with an empty workspace. The mappings are read on your device for this reply.</p>
          <p>For a worked example with two contracts and a real ChatGPT response, follow <a href="/guides/${hostedAgentGuide.slug}/#restore-the-reply">the two-document review walkthrough</a>.</p>`,
      },
    ],
  },
  {
    slug: "remove-personal-data-from-word-documents",
    related: ["how-to-redact-a-pdf", "redact-employee-records"],
    title: "How to remove personal data from a Word document",
    description:
      "Check a DOCX for names in tracked changes, comments, headers and file properties before sending an editable copy.",
    topic: "Word redaction",
    readingTime: "2 min read",
    intro:
      "You replace a client’s name in a draft agreement and send the Word file. The recipient opens the comments pane and finds a reviewer asking, “Has Marta approved this?” A clean page and a clean DOCX can be two different things.",
    sections: [
      {
        id: "decide-which-version",
        heading: "Decide which version the recipient needs",
        html: `<p>Save your working original. For a recipient who needs an editable final draft, decide which revisions belong in the final wording before preparing a copy. A tracked deletion can contain an old address, a fee or the name of a previous employee. Hiding markup only changes the editing view.</p>
          <p>If the recipient only needs to read one paragraph, an approved plain-text excerpt may be enough. Sending the whole editable file also sends all the parts of the document that the reader could open.</p>`,
      },
      {
        id: "look-beyond-the-body",
        heading: "Look beyond the main text",
        html: `<p>Add the DOCX to Redact. It extracts text from headers, footers, notes, comments and tracked edits as well as ordinary paragraphs. Review the detected names and references and search for an internal project name or email domain you know appears in the draft.</p>
          <p>In Word, inspect the cover, headers, footers and embedded pictures as well. A screenshot of an email can expose the address in its pixels even when a search for the address returns no matches. Remove or replace sensitive pictures in the source copy and process that version.</p>`,
      },
      {
        id: "remove-the-review-history",
        heading: "Export the agreed wording",
        html: `<p>In Redact’s <strong>Export</strong> dialog, review the two Word options. <strong>Accept tracked changes</strong> incorporates insertions and removes deleted text in the exported copy. <strong>Remove comments</strong> drops the comments and their authors. Both are selected by default. Confirm that the resulting wording still expresses the agreement.</p>
          <p>Use <strong>Indexed</strong> if you need to distinguish different reviewers or parties in the remaining text. Use <strong>Redact</strong> to mask marked passages when those distinctions serve no purpose.</p>`,
      },
      {
        id: "inspect-in-word",
        heading: "Inspect the downloaded DOCX",
        html: `<p>Open the exported file in Word. Read the revised clause, check the comments pane and review document properties. On supported desktop versions, open <strong>File › Info › Check for Issues › Inspect Document</strong> to inspect review history, document properties and hidden text. Read the findings before removing anything. <a href="https://support.microsoft.com/en-us/office/collab-files/remove-hidden-data-and-personal-information-by-inspecting-documents-presentations-or-workbooks">Microsoft’s Document Inspector guide</a>.</p>
          <p>Rename the file if its name identifies the client. Send this inspected copy from a separate folder so it is easy to distinguish from the working original.</p>`,
      },
    ],
  },
  {
    slug: "pseudonymization-vs-anonymization",
    related: ["redact-documents-before-using-ai", "restore-names-in-ai-responses"],
    title: "Pseudonymization vs. anonymization",
    description:
      "See what a placeholder preserves, when a key can identify someone, and why the rest of the document still matters.",
    topic: "Privacy concepts",
    readingTime: "2 min read",
    intro:
      "Replace a witness’s name with [PERSON_NAME_1] in three statements and you can still follow their account. If you keep a table linking that token to a real name, you can also identify the witness. That second fact matters when deciding who gets the statements.",
    sections: [
      {
        id: "what-the-terms-mean",
        heading: "What the terms mean",
        html: `<p>In a pseudonymized record, a person’s details are replaced so that identifying them requires additional information. Under the GDPR definition, that additional information is kept separately and protected. For the team holding a usable key, the link to the individual remains.</p>
          <p>Anonymization concerns whether someone can still be identified, including by combining the record with other information through means reasonably likely to be used. Removing a name is only one part of that assessment. <a href="https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX%3A32016R0679">GDPR, Article 4(5) and Recital 26</a>.</p>`,
      },
      {
        id: "choose-a-replacement",
        heading: "Choose the detail your reader needs",
        html: `<ul>
          <li><strong>Indexed placeholders</strong> give two witnesses different tokens, such as <code>[PERSON_NAME_1]</code> and <code>[PERSON_NAME_2]</code>. Use them when an account needs to stay traceable across several files.</li>
          <li><strong>Realistic pseudonyms</strong> make dialogue and examples easier to read aloud. Tell the reader that the names are substitutes.</li>
          <li><strong>Labels</strong> show the kind of information removed, such as <code>[PERSON_NAME]</code>. Two people can have the same label.</li>
          <li><strong>Black boxes</strong> conceal selected details in a disclosure copy. Other sentences can still give someone’s identity away.</li>
          </ul>`,
      },
      {
        id: "test-the-context",
        heading: "Read it as someone who knows the setting",
        html: `<p>Imagine a witness statement says “the only night pharmacist at the harbour branch.” Coworkers can recognize that person from the description alone. A token in the signature block does little to change that.</p>
          <p>Ask what your intended reader already knows and what they could reasonably look up. If the precise branch and shift are incidental to the account, a more general description may preserve the point. If the details are essential and make the person recognizable, limit who receives that version.</p>`,
      },
      {
        id: "keep-the-key-separate",
        heading: "Decide who needs the key",
        html: `<p>For reversible work, Redact can export a mapping for indexed placeholders or pseudonyms. Give the key a passphrase and store it separately with the person responsible for resolving identities. Share only the reviewed documents with readers who need to follow the story. If nobody will need to resolve the tokens, leave the key-file option off.</p>`,
      },
    ],
  },
  {
    slug: "redact-employee-records",
    related: ["remove-personal-data-from-word-documents", "pseudonymization-vs-anonymization"],
    title: "How to redact employee records for a handover",
    description:
      "Prepare a useful HR handover while keeping employee IDs, private contact details and health information out of the working copy.",
    topic: "HR workflows",
    readingTime: "2 min read",
    intro:
      "A manager covering a team needs to know which shifts need cover and who approves a change. A leave request might also contain a private phone number, an employee ID and a note about treatment. Start by deciding which of those details the handover actually needs.",
    sections: [
      {
        id: "define-the-handover",
        heading: "Write the handover the reader needs",
        html: `<p>For staffing cover, a line such as “Tuesday’s opening shift needs a replacement. The duty manager can approve the swap” may answer the whole question. You can write that line directly and keep the leave record in its usual restricted location.</p>
          <p>Sometimes the recipient needs evidence, such as the request and the approval date. Work on a copy containing the relevant pages or paragraphs. Leave payroll attachments, addresses and medical notes outside the handover unless the specific recipient needs them.</p>`,
      },
      {
        id: "review-employee-details",
        heading: "Review names, identifiers and sensitive phrases",
        html: `<p>When several records are needed, add the copies to one Redact collection. Choose <strong>Indexed</strong> if the reader must connect a request to the same employee’s follow-up. Check employee numbers, private email addresses, signatures and references to colleagues or dependants.</p>
          <p>Redact presents detected health and criminal-record phrases as suggestions. Open <strong>Review</strong> and accept the phrases you want to mask. Read the surrounding free text for details the detector missed, including a distinctive role, a named clinic or a reference to a particular shift.</p>`,
      },
      {
        id: "check-the-readers-view",
        heading: "Check what a colleague could infer",
        html: `<p>Within a department, “the night supervisor returning next Monday” may identify a person as readily as a name. If the recipient only needs a coverage gap, remove the identifying description and retain the date or shift needed to arrange cover. When a manager needs an employee’s identity to act, use the organization’s usual authorized workflow for that detail.</p>`,
      },
      {
        id: "prepare-the-copy",
        heading: "Hand over the reviewed copy",
        html: `<p>Inspect the export results and open every file you intend to share. Look at filenames, Word comments and any scans. Choose neutral filenames such as <code>opening-shift-handover.pdf</code>. If an archive includes a key, report or additional documents, extract just the intended copy.</p>
          <p>Redact is a standalone tool from SquadBear. For the ongoing work of managing leave approvals, time and attendance, explore <a href="https://squadbear.com/?utm_source=redact&amp;utm_medium=referral&amp;utm_campaign=employee_records_guide">SquadBear for HR teams</a>.</p>`,
      },
    ],
  },
];
