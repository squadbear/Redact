function connectTabs(demo, tablist, onSelect) {
  const tabs = [...tablist.querySelectorAll('[role="tab"]')];
  function select(selected) {
    for (const tab of tabs) {
      const active = tab === selected;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
      demo.querySelector(`#${tab.getAttribute("aria-controls")}`).hidden = !active;
    }
    onSelect?.(selected);
  }
  for (const [index, tab] of tabs.entries()) {
    tab.addEventListener("click", () => select(tab));
    tab.addEventListener("keydown", (event) => {
      const vertical = tablist.getAttribute("aria-orientation") === "vertical";
      const next = {
        [vertical ? "ArrowUp" : "ArrowLeft"]: (index - 1 + tabs.length) % tabs.length,
        [vertical ? "ArrowDown" : "ArrowRight"]: (index + 1) % tabs.length,
        Home: 0,
        End: tabs.length - 1,
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      select(tabs[next]);
      tabs[next].focus();
    });
  }
  return select;
}

function reviewedText(article) {
  return [...article.querySelectorAll(".rd-client, h3, .rd-clause, p")]
    .map((part) => part.textContent.trim())
    .join("\n\n");
}

function connectLaunchDemo(demo, status, updateMarks) {
  const modes = demo.querySelector(".rd-mode-tabs");
  const browser = demo.querySelector("#rd-browser-panel");
  const terminal = demo.querySelector("#rd-terminal-panel");
  const skill = demo.querySelector("#rd-skill-panel");
  const panels = { browser, terminal, skill };
  const workspace = demo.querySelector("[data-rd-workspace]");
  const shell = workspace.querySelector(".rd-shell");
  const chat = workspace.querySelector(".rd-chat");
  const exportSample = workspace.querySelector("[data-rd-export]");
  const approve = workspace.querySelector("[data-rd-approve]");
  const handoff = terminal.querySelector("[data-rd-handoff]");
  const edit = handoff.querySelector("[data-rd-edit]");
  const agent = handoff.querySelector("[data-rd-agent]");
  const localStart = terminal.querySelector("[data-rd-local-start]");
  const add = terminal.querySelector("[data-rd-add-samples]");
  const stages = { terminal: "choose", skill: "choose" };
  let mode = "browser";

  function render(newReply = false) {
    const panel = panels[mode];
    const localReview = mode !== "browser";
    const terminalSaved = stages.terminal === "saved" || stages.terminal === "reply";
    if (workspace.parentElement !== panel) panel.append(workspace);
    demo.dataset.mode = mode;
    terminal.querySelector(".rd-launch").hidden = terminalSaved;
    localStart.hidden = stages.terminal !== "choose";
    handoff.hidden = !terminalSaved;
    agent.hidden = stages.terminal === "reply";
    skill.querySelector("[data-rd-skill-start-area]").hidden = stages.skill !== "choose";
    skill.querySelector("[data-rd-skill-waiting]").hidden = stages.skill !== "review";
    skill.querySelector("[data-rd-skill-done]").hidden = stages.skill !== "reply";
    shell.hidden = localReview && stages[mode] !== "review";
    chat.hidden = localReview && stages[mode] !== "reply";
    workspace.hidden = shell.hidden && chat.hidden;
    approve.hidden = !localReview;
    exportSample.hidden = localReview;
    updateMarks(newReply);
  }
  function focusDocument() {
    workspace.querySelector('.rd-file-tabs [aria-selected="true"]').focus();
  }
  connectTabs(demo, modes, (tab) => {
    mode = tab.dataset.rdMode;
    render();
  });
  function showReview(message) {
    stages[mode] = "review";
    render();
    focusDocument();
    status.textContent = message;
  }
  function showReply(message) {
    stages[mode] = "reply";
    render(true);
    chat.querySelector("h3").focus();
    status.textContent = message;
  }
  skill.querySelector("[data-rd-skill-start]").addEventListener("click", () => {
    showReview("The two sample documents are open. Claude Code is waiting for your approval.");
  });
  add.addEventListener("click", () => {
    const id = Array.from(crypto.getRandomValues(new Uint8Array(10)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    handoff.querySelector("[data-rd-folder]").textContent = `.redact/r_${id.toUpperCase()}/`;
    showReview("The agreement and amendment are open for review.");
  });
  approve.addEventListener("click", () => {
    if (mode === "skill") {
      showReply("You approved the sample copies. The simulated Claude Code reply is ready.");
      return;
    }
    for (const excerpt of handoff.querySelectorAll("[data-rd-saved-doc]")) {
      const article = workspace.querySelector(
        `#rd-panel-${excerpt.dataset.rdSavedDoc} [data-rd-surface="shared"] article`,
      );
      excerpt.textContent = reviewedText(article);
      excerpt.closest("details").open = false;
    }
    stages.terminal = "saved";
    render();
    agent.focus();
    status.textContent = "Sample copies approved. The agent can now review the new folder.";
  });
  agent.addEventListener("click", () => {
    showReply("The sample agent reviewed the approved copies. Its reply is ready.");
  });
  for (const button of [edit, skill.querySelector("[data-rd-skill-edit]")]) {
    button.addEventListener("click", () => showReview("Review the documents and approve the copies again when ready."));
  }
  modes.hidden = false;
  render();
  return function invalidateApproval() {
    for (const flow of Object.keys(stages)) {
      if (stages[flow] !== "choose") stages[flow] = "review";
    }
    render();
  };
}

for (const demo of document.querySelectorAll("[data-redact-demo]")) {
  const tablist = demo.querySelector(".rd-file-tabs");
  const views = [...demo.querySelectorAll("[data-rd-view]")];
  const fields = [...demo.querySelectorAll("[data-rd-field]")];
  const output = demo.querySelector("[data-rd-output]");
  const restore = demo.querySelector("[data-rd-restore]");
  const status = demo.querySelector("[data-rd-status]");
  const note = demo.querySelector("[data-rd-note]");
  const viewer = demo.querySelector(".rd-viewer");
  const exportButton = demo.querySelector("[data-rd-export]");
  const preview = viewer.querySelector("#rd-export-preview");
  const phone = window.matchMedia("(max-width: 560px)");
  const review = demo.querySelector(".rd-review-panel");
  const reviewReason = review.querySelector(".rd-review-reason");
  const reviewStatus = review.querySelector(".rd-review-status");
  const decisions = [...review.querySelectorAll("[data-rd-decision]")];
  let activeFile = tablist.querySelector('[aria-selected="true"]');
  let phoneView = "shared";
  let decision = "pending";
  const restoredByMode = { browser: false, terminal: false, skill: false };

  function updateExportPreview() {
    if (preview.hidden) return;
    const panel = demo.querySelector(`#${activeFile.getAttribute("aria-controls")}`);
    if (preview.parentElement !== panel) panel.append(preview);
    preview.querySelector("h3").textContent = activeFile.dataset.filename.replace(/\.[^.]+$/, ".anon.txt");
    preview.querySelector("pre").textContent = reviewedText(panel.querySelector('[data-rd-surface="shared"] article'));
  }
  function setExportOpen(open) {
    preview.hidden = !open;
    exportButton.setAttribute("aria-expanded", String(open));
    exportButton.querySelector("span").textContent = open ? "Back to review" : "Export sample";
  }
  exportButton.addEventListener("click", () => {
    setExportOpen(preview.hidden);
    updateExportPreview();
  });

  function updateMarks(newReply = false) {
    if (newReply) restoredByMode[demo.dataset.mode] = false;
    const localReview = demo.dataset.mode !== "browser";
    const restored = restoredByMode[demo.dataset.mode];
    const boxes = !localReview && output.value === "boxes";
    let hasReplyNames = false;
    for (const field of fields) {
      const { rdField, original, group, role, mergeWith } = field.dataset;
      const merged = Boolean(mergeWith) && decision === "accepted";
      const owner = merged ? demo.querySelector(`[data-rd-field="${mergeWith}"]`) : field;
      const applies = owner.checked;
      field.closest("label").hidden = merged;
      field.disabled = merged;
      const replacement = boxes ? "Black box" : owner.dataset.indexed;
      demo.querySelector(`[data-rd-mapping="${rdField}"]`).textContent = applies ? replacement : "Keep original";
      for (const mark of demo.querySelectorAll(`[data-entity="${rdField}"]`)) {
        const source = mark.dataset.surface === "original";
        const reply = mark.dataset.surface === "reply";
        if (reply && applies) hasReplyNames = true;
        const showOriginal = source || !applies || (reply && restored);
        const mask = boxes && !showOriginal;
        if (mergeWith) mark.dataset.decision = decision;
        mark.classList.toggle("rd-kept", !applies || (reply && mask));
        mark.classList.toggle("rd-masked", mask && !reply);
        mark.classList.toggle("rd-restored", reply && restored && applies);
        if (mask && !reply) {
          mark.textContent = "████████";
          mark.setAttribute("role", "img");
          mark.setAttribute("aria-label", group === "person" ? "Redacted person name" : "Redacted organization name");
        } else {
          mark.removeAttribute("role");
          mark.removeAttribute("aria-label");
          mark.textContent = showOriginal ? original : mask ? role : replacement;
        }
      }
    }
    if (localReview && !preview.hidden) setExportOpen(false);
    updateExportPreview();
    demo.querySelector("[data-rd-answer-title]").textContent = restored
      ? "Restored reply · local copy"
      : localReview
        ? "Sample agent reply · reply.md"
        : "Sample agent reply";
    restore.hidden = boxes || !hasReplyNames;
    restore.classList.toggle("rd-next", localReview && !restored);
    restore.querySelector("span").textContent = restored ? "Show agent reply" : "Restore names locally";
    note.hidden = !boxes && hasReplyNames && !restored;
    if (!hasReplyNames) note.textContent = "The names in this reply are already visible in the reviewed copies.";
    else if (boxes) note.textContent = "Black boxes leave no placeholder for Redact to match back to a name.";
    else if (restored)
      note.textContent = localReview
        ? "Redact matched these placeholders using the saved review on your device."
        : "Redact matched these names using the collection on your device.";
    else note.textContent = "";
  }

  const invalidateApproval = connectLaunchDemo(demo, status, updateMarks);

  const selectDocument = connectTabs(demo, tablist, (tab) => {
    activeFile = tab;
    demo.querySelector("[data-rd-filename]").textContent = tab.dataset.filename;
    updateExportPreview();
  });
  connectTabs(demo, demo.querySelector(".rd-inspector-tabs"));
  const compact = window.matchMedia("(max-width: 760px)");
  function updateFileOrientation() {
    tablist.setAttribute("aria-orientation", compact.matches ? "horizontal" : "vertical");
  }
  updateFileOrientation();
  compact.addEventListener("change", updateFileOrientation);
  function selectView(mode) {
    for (const view of views) view.setAttribute("aria-pressed", String(view.dataset.rdView === mode));
    for (const copy of demo.querySelectorAll("[data-rd-surface]"))
      copy.hidden = mode !== "both" && copy.dataset.rdSurface !== mode;
    viewer.dataset.view = mode;
  }
  for (const button of views) {
    button.addEventListener("click", () => {
      phoneView = button.dataset.rdView;
      selectView(phoneView);
    });
  }
  function fitWorkspace() {
    demo.toggleAttribute("data-phone", phone.matches);
    const outputLocation = demo.querySelector(phone.matches ? ".rd-phone-output" : ".rd-statusbar");
    outputLocation.append(output.closest("label"));
    selectView(phone.matches ? phoneView : "both");
  }
  fitWorkspace();
  phone.addEventListener("change", fitWorkspace);
  const context = review.querySelector("[data-rd-context]");
  context.addEventListener("click", () => {
    setExportOpen(false);
    selectDocument(demo.querySelector(`#${context.dataset.rdContext}`));
    if (phone.matches) {
      phoneView = "original";
      selectView(phoneView);
    }
    demo.querySelector(".rd-original-mark.rd-suggestion").focus();
  });
  for (const button of decisions) {
    button.addEventListener("click", () => {
      decision = button.dataset.rdDecision;
      invalidateApproval();
      const pending = decision === "pending";
      review.dataset.decision = decision;
      demo.querySelector("[data-rd-pending]").textContent = pending ? "1" : "0";
      demo.querySelector("#rd-review-summary").textContent = pending ? "1 suggestion to review" : "No suggestions left";
      reviewReason.hidden = !pending;
      reviewStatus.hidden = pending;
      if (!pending) {
        reviewStatus.textContent =
          decision === "accepted"
            ? "Accepted. This mention follows Robin Ellis’s replacement setting."
            : "Kept separate. R. Ellis keeps its own replacement setting.";
      }
      for (const action of decisions) action.hidden = action.dataset.rdDecision === "pending" ? pending : !pending;
      updateMarks();
      status.textContent = pending ? "Decision undone. 1 suggestion to review." : reviewStatus.textContent;
      decisions.find((action) => !action.hidden).focus();
    });
  }
  demo.addEventListener("change", () => {
    restoredByMode.browser = false;
    invalidateApproval();
    updateMarks();
    const activeFields = fields.filter((field) => !field.disabled);
    const count = activeFields.filter((field) => field.checked).length;
    const style =
      demo.dataset.mode === "browser" ? output.selectedOptions[0].textContent.toLowerCase() : "indexed placeholders";
    status.textContent = `${count} of ${activeFields.length} entities selected. Both documents and the sample reply now use ${style}.`;
  });
  restore.addEventListener("click", () => {
    const mode = demo.dataset.mode;
    const restored = !restoredByMode[mode];
    restoredByMode[mode] = restored;
    updateMarks();
    status.textContent = restored
      ? "Names restored in the local copy of the reply."
      : "Showing the sample agent reply.";
  });
  updateMarks();
}
