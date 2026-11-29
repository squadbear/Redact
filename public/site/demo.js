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

for (const demo of document.querySelectorAll("[data-redact-demo]")) {
  const tablist = demo.querySelector(".rd-file-tabs");
  const views = [...demo.querySelectorAll("[data-rd-view]")];
  const fields = [...demo.querySelectorAll("[data-rd-field]")];
  const output = demo.querySelector("[data-rd-output]");
  const restore = demo.querySelector("[data-rd-restore]");
  const status = demo.querySelector("[data-rd-status]");
  const note = demo.querySelector("[data-rd-note]");
  const viewer = demo.querySelector(".rd-viewer");
  const phone = window.matchMedia("(max-width: 560px)");
  const review = demo.querySelector(".rd-review-panel");
  const reviewReason = review.querySelector(".rd-review-reason");
  const reviewStatus = review.querySelector(".rd-review-status");
  const decisions = [...review.querySelectorAll("[data-rd-decision]")];
  let activeFile = tablist.querySelector('[aria-selected="true"]');
  let phoneView = "shared";
  let decision = "pending";
  let restored = false;

  function updateMarks() {
    const boxes = output.value === "boxes";
    const hasReplyNames = fields.some((field) => field.checked && field.dataset.group === "person");
    for (const field of fields) {
      const { rdField, original, group, role } = field.dataset;
      const replacement = boxes ? "Black box" : field.dataset[output.value];
      demo.querySelector(`[data-rd-mapping="${rdField}"]`).textContent = field.checked ? replacement : "Keep original";
      for (const mark of demo.querySelectorAll(`[data-entity="${rdField}"]`)) {
        const source = mark.dataset.surface === "original";
        const reply = mark.dataset.surface === "reply";
        const shortName = mark.dataset.shortName;
        const applies = field.checked && (!shortName || decision === "accepted");
        const showOriginal = source || !applies || (reply && restored);
        const mask = boxes && !showOriginal;
        if (shortName) mark.dataset.decision = decision;
        mark.classList.toggle("rd-kept", !applies || (reply && mask));
        mark.classList.toggle("rd-masked", mask && !reply);
        mark.classList.toggle("rd-restored", reply && restored && field.checked);
        if (mask && !reply) {
          mark.textContent = "████████";
          mark.setAttribute("role", "img");
          mark.setAttribute("aria-label", group === "person" ? "Redacted person name" : "Redacted organization name");
        } else {
          mark.removeAttribute("role");
          mark.removeAttribute("aria-label");
          mark.textContent = showOriginal ? (shortName ?? original) : mask ? role : replacement;
        }
      }
    }
    demo.querySelector("[data-rd-answer-title]").textContent = restored
      ? "Restored reply · local copy"
      : "Sample agent reply";
    restore.hidden = boxes || !hasReplyNames;
    restore.querySelector("span").textContent = restored ? "Show agent reply" : "Restore names locally";
    note.hidden = !boxes && hasReplyNames && !restored;
    if (!hasReplyNames) note.textContent = "Both people’s names are visible in the copies for your agent.";
    else if (boxes) note.textContent = "Black boxes leave no placeholder for Redact to match back to a name.";
    else if (restored) note.textContent = "Redact matched these names using the collection on your device.";
    else note.textContent = "";
  }

  const selectDocument = connectTabs(demo, tablist, (tab) => {
    activeFile = tab;
    demo.querySelector("[data-rd-filename]").textContent = tab.dataset.filename;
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
            : "Rejected. This mention stays as written.";
      }
      for (const action of decisions) action.hidden = action.dataset.rdDecision === "pending" ? pending : !pending;
      updateMarks();
      status.textContent = pending ? "Decision undone. 1 suggestion to review." : reviewStatus.textContent;
      decisions.find((action) => !action.hidden).focus();
    });
  }
  demo.addEventListener("change", () => {
    restored = false;
    updateMarks();
    const count = fields.filter((field) => field.checked).length;
    status.textContent = `${count} of ${fields.length} entities selected. Both documents and the sample reply now use ${output.selectedOptions[0].textContent.toLowerCase()}.`;
  });
  restore.addEventListener("click", () => {
    restored = !restored;
    updateMarks();
    status.textContent = restored
      ? "Names restored in the local copy of the reply."
      : "Showing the sample agent reply.";
  });
  demo.querySelector("[data-rd-export]").addEventListener("click", () => {
    const copy = demo.querySelector(`#${activeFile.getAttribute("aria-controls")} [data-rd-surface="shared"] article`);
    const text = [...copy.querySelectorAll(".rd-client, h3, .rd-clause, p")]
      .map((part) => part.textContent.trim())
      .join("\n\n");
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = activeFile.dataset.filename.replace(/\.[^.]+$/, ".anon.txt");
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    status.textContent = `Exported ${link.download} using the selected replacements.`;
  });
  updateMarks();
}
