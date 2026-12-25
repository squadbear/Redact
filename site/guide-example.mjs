import { copyButton } from "./copy-control.mjs";

export function commandBlock(text, label = "Copy command") {
  const code = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return `<pre data-copy-block><code data-copy-text>${code}</code>${copyButton(label)}</pre>`;
}

export function promptQuote(html) {
  return `<blockquote data-copy-block><p data-copy-text>${html}</p>${copyButton("Copy prompt")}</blockquote>`;
}
