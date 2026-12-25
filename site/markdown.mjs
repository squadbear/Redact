import { Window } from "happy-dom";
import { polishPdf } from "./guide-pl.mjs";
import { guides } from "./guides.mjs";

const blockTags = new Set(["p", "pre", "blockquote", "ul", "ol", "figure", "figcaption", "details", "summary"]);

function backticks(text, minimum) {
  const runs = text.match(/`+/g) ?? [];
  return "`".repeat(Math.max(minimum, ...runs.map((run) => run.length + 1)));
}

// The guides are authored as trusted HTML fragments. A detached template supplies decoded
// text and attributes without loading any of the documents or screenshots it references.
function sectionMarkdown(template, html, page) {
  template.innerHTML = html;
  function children(parent) {
    const paragraphs = [];
    let inline = "";
    for (const child of parent.childNodes) {
      const content = convert(child);
      if (blockTags.has(child.localName)) {
        if (inline.trim()) paragraphs.push(inline.trim());
        if (content) paragraphs.push(content);
        inline = "";
      } else {
        inline += content;
      }
    }
    if (inline.trim()) paragraphs.push(inline.trim());
    return paragraphs.join("\n\n");
  }

  function convert(node) {
    if (node.nodeType === 3) return node.textContent.replace(/\s+/g, " ");
    if (node.nodeType !== 1 || node.hasAttribute("data-copy-button")) return "";
    switch (node.localName) {
      case "strong":
        return `**${children(node)}**`;
      case "em":
        return `*${children(node)}*`;
      case "br":
        return "  \n";
      case "code": {
        const value = node.textContent;
        const ticks = backticks(value, 1);
        const padding = value.startsWith("`") || value.endsWith("`") ? " " : "";
        return `${ticks}${padding}${value}${padding}${ticks}`;
      }
      case "pre": {
        const value = (node.querySelector("code") ?? node).textContent.replace(/\n$/, "");
        const ticks = backticks(value, 3);
        return `${ticks}\n${value}\n${ticks}`;
      }
      case "a":
        return `[${children(node)}](${new URL(node.getAttribute("href"), page).href})`;
      case "img":
        return `![${node.getAttribute("alt") ?? ""}](${new URL(node.getAttribute("src"), page).href})`;
      case "blockquote":
        return children(node)
          .split("\n")
          .map((line) => (line ? `> ${line}` : ">"))
          .join("\n");
      case "summary":
        return `### ${children(node)}`;
      case "ul":
      case "ol":
        return Array.from(node.children, (item, index) => {
          const marker = node.localName === "ul" ? "- " : `${Number(node.getAttribute("start") ?? 1) + index}. `;
          const indent = " ".repeat(marker.length);
          return marker + children(item).replace(/\n(?=.)/g, `\n${indent}`);
        }).join("\n");
      default:
        return children(node);
    }
  }
  return children(template.content);
}

function guideUrl(guide, origin) {
  return new URL(`/${guide === polishPdf ? "poradniki" : "guides"}/${guide.slug}/`, origin);
}

function guideLink(guide, origin) {
  return `[${guide.title}](${guideUrl(guide, origin)}index.md)`;
}

export function renderMarkdownGuides(origin = "https://redact.squadbear.com") {
  const template = new Window().document.createElement("template");
  const pages = new Map();
  const index = [
    "# Document redaction guides",
    `[HTML](${new URL("/guides/", origin)})`,
    guides.map((guide) => `- ${guideLink(guide, origin)} — ${guide.description}`).join("\n"),
    "## Po polsku",
    `- ${guideLink(polishPdf, origin)} — ${polishPdf.description}`,
  ];
  pages.set("/guides/index.md", `${index.join("\n\n")}\n`);

  for (const guide of [...guides, polishPdf]) {
    const url = guideUrl(guide, origin);
    const article = [`# ${guide.title}`, `[HTML](${url})`, guide.intro];
    for (const section of guide.sections)
      article.push(`## ${section.heading}`, sectionMarkdown(template, section.html, url));

    const action = guide.action ?? { label: guide === polishPdf ? "Otwórz Redact" : "Open Redact", href: "/app/" };
    article.push(`[${action.label}](${new URL(action.href, url)})`);
    if (guide.related?.length) {
      article.push(
        "## Related guides",
        guide.related
          .map(
            (slug) =>
              `- ${guideLink(
                guides.find((g) => g.slug === slug),
                origin,
              )}`,
          )
          .join("\n"),
      );
    }
    pages.set(`${url.pathname}index.md`, `${article.join("\n\n")}\n`);
  }
  return pages;
}
