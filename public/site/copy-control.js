const notice = document.createElement("span");
notice.className = "copy-notice";
notice.setAttribute("role", "status");
document.body.append(notice);
let noticeTimer;

function report(message, manual = false) {
  clearTimeout(noticeTimer);
  notice.toggleAttribute("data-manual", manual);
  notice.textContent = message;
  noticeTimer = setTimeout(
    () => {
      notice.textContent = "";
      notice.removeAttribute("data-manual");
    },
    manual ? 6000 : 2000,
  );
}

for (const button of document.querySelectorAll("[data-copy-button]")) {
  const block = button.closest("[data-copy-block]");
  const source = block?.querySelector("[data-copy-text]") ?? block?.querySelector("code");
  if (!source) continue;

  const label = button.title;
  let resetTimer;
  button.hidden = false;
  button.addEventListener("click", async () => {
    clearTimeout(resetTimer);
    try {
      await navigator.clipboard.writeText(source.textContent);
    } catch {
      const range = document.createRange();
      range.selectNodeContents(source);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      button.removeAttribute("data-copied");
      button.title = label;
      report("Text selected. Copy it using your device’s copy action.", true);
      return;
    }
    button.setAttribute("data-copied", "");
    button.title = "Copied";
    report("Copied to clipboard.");
    resetTimer = setTimeout(() => {
      button.removeAttribute("data-copied");
      button.title = label;
    }, 2000);
  });
}
