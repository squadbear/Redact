import {
  ArrowLeftRight,
  Bot,
  Check,
  CheckCheck,
  ClipboardCheck,
  Eye,
  FileText,
  FolderClosed,
  FolderOpen,
  Highlighter,
  MessageSquareText,
  PanelLeft,
  PanelsTopLeft,
  ShieldCheck,
  SquareTerminal,
  Undo2,
  Users,
  X,
} from "lucide-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { copyButton } from "./copy-control.mjs";

const shortForm = {
  id: "short-form",
  original: "R. Ellis",
  indexed: "[PERSON_NAME_2]",
  group: "person",
  mergeWith: "consultant",
};

const entities = [
  {
    id: "consultant",
    original: "Robin Ellis",
    indexed: "[PERSON_NAME_1]",
    role: "The consultant",
    group: "person",
  },
  shortForm,
  {
    id: "editor",
    original: "Mika Hart",
    indexed: "[PERSON_NAME_3]",
    role: "the editor",
    group: "person",
  },
  {
    id: "client",
    original: "Halden Studio",
    indexed: "[ORGANIZATION_NAME_1]",
    group: "org",
  },
];

const documents = [
  {
    id: "agreement",
    title: "Consulting agreement",
    filename: "Agreement.pdf",
    format: "PDF",
    clause: "Clause 3",
    mentions: 4,
    body: (
      mark,
    ) => `<p>${mark("consultant")} (the consultant) will send the draft report to ${mark("editor")} (the editor) by <strong>12 June</strong>.</p>
      <p>The editor has five working days to return comments to ${mark(shortForm.id)}.</p>`,
  },
  {
    id: "amendment",
    title: "Delivery amendment",
    filename: "Amendment.docx",
    format: "DOCX",
    clause: "Amendment 1",
    mentions: 3,
    body: (
      mark,
    ) => `<p>${mark("consultant")} will send the draft report to ${mark("editor")} by <strong>19 June</strong>.</p>
      <p>This replaces the delivery date in clause 3 of the consulting agreement. All other terms of that clause stay the same.</p>`,
  },
];

function icon(shape, size = 16) {
  return renderToStaticMarkup(createElement(shape, { size, strokeWidth: 1.7, "aria-hidden": true, focusable: false }));
}

function mention(id, surface) {
  const entity = entities.find((item) => item.id === id);
  const classes = [`rd-mark rd-${entity.group} rd-${surface}-mark`];
  let suggestion = "";
  if (entity.mergeWith) {
    classes.push("rd-suggestion");
    suggestion = ` data-decision="pending"${surface === "original" ? ' tabindex="-1"' : ""}`;
  }
  return `<span class="${classes.join(" ")}" data-entity="${id}" data-surface="${surface}"${suggestion}>${surface === "original" ? entity.original : entity.indexed}</span>`;
}

function documentCopy(doc, surface) {
  const original = surface === "original";
  const label = original ? "Original" : "Copy for your agent";
  return `<div class="rd-copy" data-rd-surface="${surface}">
    <div class="rd-copy-label">${icon(original ? Highlighter : Eye, 14)} ${label}</div>
    <article class="rd-paper" aria-label="${label} of ${doc.title.toLowerCase()}">
      <div class="rd-client">${mention("client", surface)}</div>
      <h3>${doc.title}</h3><div class="rd-clause">${doc.clause} · Delivery schedule</div>
      <div class="rd-doc-body">${doc.body((id) => mention(id, surface))}</div>
    </article></div>`;
}

function entityField(entity) {
  return `<label class="rd-entity rd-${entity.group}">
    <input type="checkbox" checked aria-label="Replace ${entity.original}" data-rd-field="${entity.id}" data-original="${entity.original}" data-indexed="${entity.indexed}" data-role="${entity.role ?? ""}" data-group="${entity.group}"${entity.mergeWith ? ` data-merge-with="${entity.mergeWith}"` : ""}>
    <span><strong>${entity.original}</strong><small data-rd-mapping="${entity.id}">${entity.indexed}</small></span></label>`;
}

function terminalPanel() {
  const savedFiles = documents.map((doc, i) => {
    const filename = `Source-${String(i + 1).padStart(2, "0")}.${doc.format.toLowerCase()}`;
    return `<details><summary><code>${filename}</code></summary><p class="rd-saved-text" data-rd-saved-doc="${doc.id}"></p></details>`;
  });
  return `<div id="rd-terminal-panel" role="tabpanel" aria-labelledby="rd-terminal-tab" hidden>
    <div class="rd-launch">
      <div class="rd-launch-intro"><h3>Prepare files for your agent</h3>
        <p>With Node.js 22.13 or later, this command opens Redact in your browser. Approve the copies, then give your agent the new folder printed in your terminal.</p></div>
      <div class="rd-console">
        <div class="rd-console-bar"><span>${icon(SquareTerminal, 15)} Simulated terminal</span></div>
        <div class="rd-console-body"><div class="rd-copy-row" data-copy-block><div class="rd-command"><span aria-hidden="true">$</span><code data-copy-text>npx @squadbear/redact files</code></div>${copyButton("Copy command")}</div>
          <p class="rd-transcript">Opening Redact in your browser. Waiting for your review.</p>
        </div>
      </div>
    </div>
    <div class="rd-local-start" data-rd-local-start>
      <div class="rd-local-title"><span class="rd-bear" aria-hidden="true"></span> Local review</div>
      <div class="rd-local-content"><div><h3>Redact documents</h3>
        <p>Try the agreement and its amendment. You choose which names to replace before sharing the copies.</p></div>
        <button type="button" class="rd-terminal-action rd-next" data-rd-add-samples>${icon(FolderOpen, 16)} Add sample documents</button>
      </div>
    </div>
    <div class="rd-handoff" data-rd-handoff hidden>
      <div class="rd-local-title">${icon(ClipboardCheck)} Approved files
        <button type="button" class="rd-edit-review" data-rd-edit>Edit review</button></div>
      <div class="rd-handoff-body">
        <div class="rd-saved-files"><p>${icon(FolderOpen)} <code data-rd-folder></code></p>
          ${savedFiles.join("")}
          <p class="rd-companion"><code>Reviewed.md</code> contains the approved PDF text.</p>
        </div>
        <div class="rd-agent-prompt"><h3>Ask your agent</h3>
          <p>Try the sample prompt below. For a real review, give your agent access to just the approved folder.</p>
          <div class="rd-copy-row rd-prompt-block" data-copy-block><blockquote data-copy-text>Read @Reviewed.md and @Source-02.docx. Who sends the draft to whom, and which deadline changed? Keep the placeholders and save your answer as reply.md.</blockquote>${copyButton("Copy agent prompt")}</div>
          <button type="button" class="rd-terminal-action rd-next" data-rd-agent>${icon(MessageSquareText)} Review with agent</button>
        </div>
      </div>
    </div>
  </div>`;
}

function skillPanel() {
  return `<div id="rd-skill-panel" role="tabpanel" aria-labelledby="rd-skill-tab" hidden>
    <div class="rd-launch rd-skill-install">
      <div class="rd-launch-intro"><h3>Install the skill in your project</h3>
        <p>Run once in your project terminal with Node.js 22.13 or later.</p></div>
      <div class="rd-console rd-copy-row" data-copy-block>
        <div class="rd-command"><span aria-hidden="true">$</span><code data-copy-text>npx @squadbear/redact skill</code></div>${copyButton("Copy install command")}
      </div>
    </div>
    <div class="rd-launch" data-rd-skill-start-area>
      <div class="rd-launch-intro"><h3>Start a review in Claude Code</h3>
        <p>Open Claude Code in that project. Use <code>/redact</code> to review the files you select.</p>
        <a class="rd-skill-guide" href="/guides/redact-documents-from-your-terminal/#claude-code">Claude Code walkthrough</a>
      </div>
      <div class="rd-console">
        <div class="rd-console-bar"><span>${icon(MessageSquareText, 15)} Claude Code · sample conversation</span></div>
        <div class="rd-console-body"><div class="rd-copy-row" data-copy-block><p class="rd-command"><span aria-hidden="true">›</span><code data-copy-text><strong>/redact</strong> Compare the two documents I select. Which deadline changed?</code></p>${copyButton("Copy slash command")}</div>
          <button type="button" class="rd-terminal-action rd-next" data-rd-skill-start>${icon(Bot, 15)} Try /redact</button>
        </div>
      </div>
    </div>
    <div class="rd-local-start" data-rd-skill-waiting hidden>
      <div class="rd-local-title"><span class="rd-bear" aria-hidden="true"></span> Local review</div>
      <p class="rd-skill-message">Check the names in both documents. Claude will read the copies you approve.</p>
    </div>
    <div class="rd-handoff" data-rd-skill-done hidden>
      <div class="rd-local-title">${icon(MessageSquareText, 15)} Claude Code
        <button type="button" class="rd-edit-review" data-rd-skill-edit>Edit review</button></div>
      <p class="rd-skill-message">Claude compared the approved copies and saved <code>reply.md</code>.</p>
    </div>
  </div>`;
}

export function renderDemo() {
  const agreement = documents[0];
  const tabs = documents.map(
    (
      doc,
      index,
    ) => `<button type="button" role="tab" id="rd-tab-${doc.id}" aria-controls="rd-panel-${doc.id}" aria-selected="${index === 0}" aria-label="${doc.filename}" tabindex="${index ? -1 : 0}" data-filename="${doc.filename}">
    <span aria-hidden="true" class="rd-format rd-format-${doc.format.toLowerCase()}">${doc.format}</span><span class="rd-file-meta"><strong>${doc.filename.slice(0, doc.filename.lastIndexOf("."))}<span class="rd-file-extension">.${doc.format.toLowerCase()}</span></strong><small>1 page · ${doc.mentions} mentions</small></span></button>`,
  );
  const panels = documents.map(
    (
      doc,
      index,
    ) => `<div class="rd-pair" id="rd-panel-${doc.id}" role="tabpanel" aria-labelledby="rd-tab-${doc.id}" tabindex="0"${index ? " hidden" : ""}>
    ${documentCopy(doc, "original")}${documentCopy(doc, "shared")}</div>`,
  );

  return `<div class="rd-demo" data-redact-demo>
    <div class="rd-mode-tabs" role="tablist" aria-label="How to start Redact" hidden>
      <button type="button" role="tab" id="rd-browser-tab" data-rd-mode="browser" aria-controls="rd-browser-panel" aria-selected="true">${icon(PanelsTopLeft, 16)} Browser</button>
      <button type="button" role="tab" id="rd-terminal-tab" data-rd-mode="terminal" aria-controls="rd-terminal-panel" aria-selected="false" tabindex="-1">${icon(SquareTerminal, 16)} Terminal <span>(npx)</span></button>
      <button type="button" role="tab" id="rd-skill-tab" data-rd-mode="skill" aria-controls="rd-skill-panel" aria-selected="false" tabindex="-1">${icon(Bot, 16)} Skill <span>(slash command)</span></button>
    </div>
    ${terminalPanel()}
    ${skillPanel()}
    <div role="tabpanel" id="rd-browser-panel" aria-labelledby="rd-browser-tab"><div data-rd-workspace>
    <div class="rd-shell">
      <div class="rd-appbar"><div class="rd-app-name"><span class="rd-bear" aria-hidden="true"></span><strong>SquadBear<small>Redact</small></strong></div>
        <span class="rd-slash" aria-hidden="true">/</span><div class="rd-collection">${icon(FolderClosed, 15)} Contract review</div>
        <span class="rd-sample">Sample collection</span>
        <button type="button" class="rd-export" data-rd-export aria-expanded="false" aria-controls="rd-export-preview">${icon(FileText, 15)} <span>Export sample</span></button>
        <button type="button" class="rd-export rd-next" data-rd-approve hidden>${icon(ClipboardCheck, 15)} Approve and save files</button>
      </div>
      <div class="rd-workbench">
        <div class="rd-files"><div class="rd-pane-heading">${icon(PanelLeft, 15)} <strong>Documents</strong><span class="rd-count">2</span></div>
          <div class="rd-file-tabs" role="tablist" aria-label="Sample documents" aria-orientation="vertical">${tabs.join("")}</div>
        </div>
        <div class="rd-viewer"><div class="rd-phone-output"></div><div class="rd-viewbar"><span class="rd-filename">${icon(FileText, 15)}<strong data-rd-filename>Agreement.pdf</strong></span>
          <div class="rd-views rd-phone-views" role="group" aria-label="Document view">
            <button type="button" data-rd-view="original" aria-pressed="false">${icon(Highlighter, 14)} Original</button>
            <button type="button" data-rd-view="shared" aria-pressed="true">${icon(Eye, 14)} Agent copy</button>
          </div></div>
          ${panels.join("")}
          <section class="rd-preview" id="rd-export-preview" aria-labelledby="rd-preview-name" hidden>
            <header class="rd-local-title rd-preview-header">${icon(FileText, 16)}<h3 id="rd-preview-name"></h3></header>
            <pre class="rd-preview-text"></pre>
          </section>
        </div>
        <div class="rd-entities"><div class="rd-inspector-tabs" role="tablist" aria-label="Collection inspector">
            <button type="button" role="tab" class="rd-inspector-tab" id="rd-entities-tab" aria-selected="false" aria-controls="rd-entity-fields" tabindex="-1">${icon(Users, 14)} Entities</button>
            <button type="button" role="tab" class="rd-inspector-tab" id="rd-review-tab" aria-selected="true" aria-controls="rd-review-panel" aria-describedby="rd-review-summary">${icon(ClipboardCheck, 14)} Review <span aria-hidden="true" class="rd-count" data-rd-pending>1</span></button>
          </div>
          <span class="rd-sr" id="rd-review-summary">1 suggestion to review</span>
          <div class="rd-review-panel" role="tabpanel" id="rd-review-panel" aria-labelledby="rd-review-tab" data-decision="pending">
            <button class="rd-review-file" type="button" data-rd-context="rd-tab-${agreement.id}" aria-label="Show ${shortForm.original} in ${agreement.filename}">${icon(FileText, 13)} ${agreement.filename}</button>
            <strong class="rd-review-name">${shortForm.original}</strong>
            <p class="rd-review-reason">Is this Robin Ellis? Accept to use Robin’s replacement for both names.</p>
            <p class="rd-review-status" hidden></p>
            <div class="rd-review-actions">
              <button type="button" data-rd-decision="accepted">${icon(Check, 14)} Accept</button>
              <button type="button" class="rd-reject" data-rd-decision="rejected">${icon(X, 14)} Reject</button>
              <button type="button" class="rd-undo" data-rd-decision="pending" hidden>${icon(Undo2, 14)} Undo</button>
            </div>
          </div>
          <div class="rd-entity-body" role="tabpanel" id="rd-entity-fields" aria-labelledby="rd-entities-tab" hidden><div class="rd-group"><span class="rd-swatch rd-person" aria-hidden="true"></span>People</div>${entities
            .filter((e) => e.group === "person")
            .map(entityField)
            .join("")}
          <div class="rd-group"><span class="rd-swatch rd-org" aria-hidden="true"></span>Organizations</div>${entities
            .filter((e) => e.group === "org")
            .map(entityField)
            .join("")}</div>
        </div>
      </div>
      <div class="rd-statusbar"><span>${icon(ShieldCheck, 15)} Processed in your browser</span>
        <label class="rd-output">Output style <select data-rd-output><option value="indexed">Indexed placeholders</option><option value="boxes">Black boxes</option></select></label>
      </div>
    </div>
    <div class="rd-chat">
      <div class="rd-question" data-copy-block><div class="rd-copy-row"><span class="rd-chat-label">${icon(MessageSquareText)} Your question</span>${copyButton("Copy sample question")}</div><p data-copy-text>Compare the agreement and amendment. Who sends the draft, to whom, and when?</p></div>
      <div class="rd-answer"><div class="rd-answer-head"><h3 tabindex="-1">${icon(CheckCheck)} <span data-rd-answer-title>Sample agent reply</span></h3>
        <button type="button" class="rd-restore" data-rd-restore aria-controls="rd-answer-text">${icon(ArrowLeftRight, 14)} <span>Restore names locally</span></button></div>
        <p id="rd-answer-text">${mention("consultant", "reply")} must send the draft to ${mention("editor", "reply")} by <strong>19 June</strong>, seven days later than the original 12 June deadline. The editor still has five working days to comment.</p>
        <p class="rd-answer-note" data-rd-note hidden></p>
      </div>
    </div>
    </div></div>
    <span class="rd-sr" role="status" data-rd-status></span>
    <noscript><p class="rd-noscript">Enable JavaScript to review suggestions, switch documents and restore the example reply.</p></noscript>
  </div>`;
}
