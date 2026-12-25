import { Check, Copy } from "lucide-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

export function copyButton(label = "Copy command") {
  const icon = { size: 16, strokeWidth: 1.7, "aria-hidden": true, focusable: false };
  return renderToStaticMarkup(
    createElement(
      "button",
      {
        type: "button",
        className: "copy-button",
        "data-copy-button": "",
        "aria-label": label,
        title: label,
        hidden: true,
      },
      createElement(Copy, { ...icon, className: "copy-icon" }),
      createElement(Check, { ...icon, className: "copy-check" }),
    ),
  );
}
