import {
  ArrowDown,
  ArrowUpRight,
  BookOpen,
  CodeXml,
  FileText,
  Layers2,
  LockKeyhole,
  MessageSquareMore,
  Plus,
  ScanText,
  SquareTerminal,
  X,
} from "lucide-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { agentInstructions } from "./agent-instructions.mjs";
import { renderDemo } from "./demo.mjs";
import { polishPdf } from "./guide-pl.mjs";
import { guides } from "./guides.mjs";
import { renderMarkdownGuides } from "./markdown.mjs";
import { terminalGuide } from "./terminal-guide.mjs";

const origin = "https://redact.squadbear.com";
const repository = "https://github.com/squadbear/Redact";
const publisher = { "@type": "Organization", name: "SquadBear", url: "https://squadbear.com/" };
const enPdf = "/guides/how-to-redact-a-pdf/";
const plPdf = "/poradniki/jak-zanonimizowac-pdf/";
const ownerUrl = (placement) =>
  `https://squadbear.com/?utm_source=redact&amp;utm_medium=referral&amp;utm_content=${placement}`;
const escapeHtml = (value) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const guidePath = (guide) => `/guides/${guide.slug}/`;
const terminalPath = guidePath(terminalGuide);

function icon(shape, size = 18) {
  return renderToStaticMarkup(createElement(shape, { size, strokeWidth: 1.7, "aria-hidden": true, focusable: false }));
}

function wordmark(pl = false) {
  return `<a class="wordmark" href="/" aria-label="${pl ? "SquadBear Redact, strona główna" : "SquadBear Redact home"}">
    <span class="brand-bear" aria-hidden="true"></span><span class="word-name">Redact</span><span class="word-by">${pl ? "od" : "by"} <b>SquadBear</b></span></a>`;
}

function header(path, pl) {
  return `<a class="skip" href="#main">${pl ? "Przejdź do treści" : "Skip to content"}</a>
    <header class="masthead"><div class="wrap mast-inner">${wordmark(pl)}
      <nav class="site-nav" aria-label="${pl ? "Nawigacja główna" : "Main navigation"}">
        <a ${path === "/guides/" ? 'aria-current="page"' : ""} href="/guides/">${pl ? "Poradniki (EN)" : "Guides"}</a>
        <a class="nav-source" href="${repository}">${icon(CodeXml, 17)} GitHub</a>
        <a class="btn btn-nav" href="/app/">${pl ? "Otwórz Redact" : "Open app"}</a>
      </nav></div></header>`;
}

function footer(pl) {
  return `<footer class="site-footer"><div class="wrap foot-inner"><div>${wordmark(pl)}
    <p>${pl ? "Darmowe narzędzie o otwartym kodzie." : "Free and open source under Apache 2.0."}</p></div>
    <nav aria-label="${pl ? "Stopka" : "Footer"}"><a href="/app/">${pl ? "Aplikacja" : "Workspace"}</a><a href="${terminalPath}">${pl ? "Poradnik dla terminala (EN)" : "Terminal guide"}</a><a href="/guides/">${pl ? "Poradniki (EN)" : "Guides"}</a><a href="/agent-guide.md" type="text/markdown">${pl ? "Dla agentów (EN)" : "For agents"}</a><a href="${repository}">GitHub</a><a href="${plPdf}" lang="pl">Poradnik po polsku</a><a href="${ownerUrl("footer")}">SquadBear HR</a></nav></div></footer>`;
}

function layout({ path, title, description, body, schema, pl = false, article = false }) {
  const home = path === "/";
  const alternates =
    path === enPdf || path === plPdf
      ? `<link rel="alternate" hreflang="en" href="${origin + enPdf}"><link rel="alternate" hreflang="pl" href="${origin + plPdf}">`
      : "";
  const sharedImage = origin + "/squadbear-redact-social.png";
  return `<!doctype html><html lang="${pl ? "pl" : "en"}"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="theme-color" content="#ffffff"><meta name="color-scheme" content="light"><title>${escapeHtml(title)}</title>
    <meta name="description" content="${escapeHtml(description)}"><link rel="canonical" href="${origin + path}">${alternates}
    <link rel="describedby" href="/llms.txt">${home ? '<link rel="help" type="text/markdown" href="/agent-guide.md">' : `<link rel="alternate" type="text/markdown" href="${path}index.md">`}
    <link rel="icon" href="/site/bear.png" type="image/png"><link rel="stylesheet" href="/site/site.css">
    ${home ? '<link rel="stylesheet" href="/site/demo.css"><script type="module" src="/site/demo.js"></script>' : ""}
    ${body.includes("data-copy-block") ? '<script type="module" src="/site/copy-control.js"></script>' : ""}
    <meta property="og:type" content="${article ? "article" : "website"}"><meta property="og:site_name" content="SquadBear Redact">
    <meta property="og:locale" content="${pl ? "pl_PL" : "en_US"}"><meta property="og:url" content="${origin + path}"><meta property="og:title" content="${escapeHtml(title)}"><meta property="og:description" content="${escapeHtml(description)}">
    <meta property="og:image" content="${sharedImage}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
    <meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="${sharedImage}">
    <script type="application/ld+json">${JSON.stringify(schema).replaceAll("<", "\\u003c")}</script>
    </head><body${home ? ' class="landing"' : ""}>${header(path, pl)}${body}${footer(pl)}</body></html>`;
}

const guideArts = {
  "how-to-redact-a-pdf": ["pdf", "PDF"],
  "review-documents-with-a-hosted-ai-agent": ["chat", icon(MessageSquareMore, 88)],
  [terminalGuide.slug]: ["terminal", icon(SquareTerminal, 88)],
  "redact-documents-before-using-ai": ["ai", "[…]"],
  "restore-names-in-ai-responses": ["reply", "Aa"],
  "remove-personal-data-from-word-documents": ["word", "DOCX"],
  "pseudonymization-vs-anonymization": ["token", "[…]"],
  "redact-employee-records": ["hr", "HR"],
};

function cover(guide) {
  const [variant, label] = guideArts[guide.slug] ?? ["pdf", "GUIDE"];
  return `<div aria-hidden="true" class="cover cover-${variant}"><span class="cover-art">${label}</span></div>`;
}

function guideCard(guide) {
  return `<a class="guide-card" href="${guidePath(guide)}">${cover(guide)}<div class="card-body">
    <h3>${escapeHtml(guide.title)}</h3><p>${escapeHtml(guide.description)}</p>
    <div class="byline"><span>${escapeHtml(guide.topic)}</span><span>${escapeHtml(guide.readingTime)}</span><i class="card-arrow" aria-hidden="true">↗</i></div></div></a>`;
}

function bridge() {
  return `<aside class="bridge wrap"><div class="bridge-inner"><div>
    <h2><span class="bridge-mark" aria-hidden="true"></span>Built by SquadBear</h2><p>Redact is a free tool from SquadBear. Our HR workspace helps teams manage leave, track time and look after employee records.</p></div>
    <a class="btn btn-outline" href="${ownerUrl("homepage")}">Explore SquadBear HR <span aria-hidden="true">↗</span></a></div></aside>`;
}

const faq = [
  [
    "Does Redact upload my documents?",
    "Redact reads your documents on your device. Your browser downloads the app and the model that finds personal details. Your files and their contents are never uploaded to Redact. You choose which copies to share with your agent.",
  ],
  [
    "Which redactions can I reverse in an agent’s reply?",
    "In the web app, you can restore indexed placeholders using the same collection or the CSV or JSON key saved with the export. Black boxes and shared labels leave no unique value to match back to a person.",
  ],
  [
    "Can I use Redact for a single sensitive file?",
    "Open an incognito workspace for a one-off review. Closing the tab clears its in-memory workspace. Files you downloaded remain on your device.",
  ],
  [
    "Can Redact find names in a scanned PDF?",
    "Detection reads a PDF’s text layer. Redact flags scanned pages that have no text layer. Review those pages visually, draw boxes over details or black out an entire page on export.",
  ],
  [
    "Which languages and file types does Redact support?",
    "You can open PDF, DOCX, plain text and Markdown files. The detection model covers the 24 official EU languages, with additional rules for identifiers such as Polish PESEL numbers. Review the suggestions in context before exporting.",
  ],
];

function home() {
  const featured = guides.slice(0, 3);
  const body = `<main id="main"><section class="hero wrap" aria-labelledby="hero-title">
    <div class="hero-heading"><p class="hero-kicker"><span class="redact-glyph" aria-hidden="true"></span>Free &amp; open-source redaction in your browser</p>
      <h1 id="hero-title">Give your agent<br>a <em>redacted copy.</em></h1></div>
    <div class="hero-intro"><p class="hero-summary"><strong>Your original files stay on your device.</strong> Drop in a document and choose which names to replace before sharing the copy with ChatGPT, Claude or your own agent. Paste the reply back to restore the names.</p>
      <div class="hero-actions"><a class="btn btn-primary" href="/app/">Open in browser ${icon(ArrowUpRight, 17)}</a><a class="btn btn-outline" href="#demo">Try the demo ${icon(ArrowDown, 16)}</a></div>
    </div></section>
    <section class="workspace-section wrap" id="demo" aria-label="Redaction demo">
      ${renderDemo()}</section>
    <p class="terminal-entry wrap">Already working in a terminal or Claude Code? <a href="${terminalPath}">Read the terminal guide <span aria-hidden="true">→</span></a></p>
    <section class="workflow wrap" aria-labelledby="workflow-title"><h2 id="workflow-title">Review a collection with your agent.</h2>
      <ol class="workflow-list">
      <li>${icon(ScanText, 23)}<div><h3>Prepare the documents</h3><p>Add related files to one collection. Review highlighted names and identifiers, then mark anything your agent should never see.</p></div></li>
      <li>${icon(Layers2, 23)}<div><h3>Share the reviewed copies</h3><p>Keep each person recognizable across files with a consistent placeholder. Black out other details, check the exports and attach the copies to your prompt.</p></div></li>
      <li>${icon(LockKeyhole, 23)}<div><h3>Bring the reply back</h3><p>Paste the reply into <strong>Restore agent reply</strong>. Use the original collection or its exported CSV or JSON key to put the names back on your device.</p></div></li></ol></section>
    <section class="library featured" aria-labelledby="library-title"><div class="wrap">
      <div class="section-top"><h2 id="library-title">Document redaction guides</h2>
      <a class="all-guides" href="/guides/">All guides <span aria-hidden="true">→</span></a></div>
      <div class="cards">${featured.map(guideCard).join("")}</div></div></section>
    <section class="faq wrap" aria-labelledby="faq-title"><h2 id="faq-title">Common questions</h2>
      <div class="faq-list">${faq.map(([q, a]) => `<details><summary>${q}${icon(Plus)}</summary><p>${a}</p></details>`).join("")}</div></section>
    ${bridge()}</main>`;
  return layout({
    path: "/",
    title: "Redact PDF & Word files before sharing with AI | SquadBear Redact",
    description:
      "Replace personal details with placeholders before sharing documents with an AI agent. Restore the names in its reply locally. Free, open-source redaction for PDF, Word, text and Markdown.",
    body,
    schema: {
      "@context": "https://schema.org",
      "@type": "WebApplication",
      name: "SquadBear Redact",
      url: origin + "/app/",
      mainEntityOfPage: origin + "/",
      applicationCategory: "SecurityApplication",
      operatingSystem: "Any",
      isAccessibleForFree: true,
      offers: { "@type": "Offer", price: "0", priceCurrency: "EUR" },
      sameAs: repository,
      license: "https://www.apache.org/licenses/LICENSE-2.0",
      publisher,
    },
  });
}

function directory() {
  const description =
    "Practical guides to redacting PDFs, cleaning Word documents and replacing personal data before you share a file with an AI assistant.";
  return layout({
    path: "/guides/",
    title: "Document redaction guides for PDF, Word and AI | SquadBear Redact",
    description,
    body: `<main id="main" class="library guide-library"><div class="wrap"><div class="directory-intro"><p class="eyebrow"><span class="section-mark"></span>Field guides</p><h1>Document redaction guides</h1><p>${description}</p></div>
    <div class="cards">${guides.map(guideCard).join("")}</div><p class="language-link"><span lang="pl">Po polsku</span><a href="${plPdf}" lang="pl">${polishPdf.title}</a></p></div></main>`,
    schema: {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: "Document redaction guides",
      url: origin + "/guides/",
      description,
      hasPart: guides.map((g) => ({ "@type": "Article", name: g.title, url: origin + guidePath(g) })),
      publisher,
    },
  });
}

function articlePage(guide, pl = false) {
  const path = pl ? plPdf : guidePath(guide);
  const pdf = path === enPdf || pl;
  const action = guide.action ?? {
    title: pl ? "Przygotuj własną kopię" : "Redact your own document",
    label: pl ? "Otwórz Redact" : "Open Redact",
    href: "/app/",
  };
  const related = (guide.related ?? []).map((slug) => guides.find((item) => item.slug === slug)).filter(Boolean);
  const toc = guide.sections.map((s) => `<li><a href="#${s.id}">${escapeHtml(s.heading)}</a></li>`).join("");
  return layout({
    path,
    title: guide.title + " | SquadBear Redact",
    description: guide.description,
    article: true,
    pl,
    body: `<main id="main" class="article-page"><div class="wrap"><div class="article-intro">
      <nav class="crumbs" aria-label="${pl ? "Ścieżka nawigacji" : "Breadcrumb"}"><a href="/">Redact</a><span>/</span><a href="/guides/">${pl ? "Poradniki (EN)" : "Guides"}</a></nav>
      <div class="byline"><span>${escapeHtml(guide.topic)}</span><span>${escapeHtml(guide.readingTime)}</span></div>
      <h1>${escapeHtml(guide.title)}</h1><p class="article-lede">${escapeHtml(guide.intro)}</p>
      <div class="article-credit"><span class="credit-bear"></span>SquadBear${pdf ? `<span>·</span><a lang="${pl ? "en" : "pl"}" hreflang="${pl ? "en" : "pl"}" href="${pl ? enPdf : plPdf}">${pl ? "Read in English" : "Czytaj po polsku"}</a>` : ""}<span>·</span><a type="text/markdown" href="${path}index.md">${pl ? "Wersja Markdown" : "View as Markdown"}</a></div></div>
      <div class="article-grid"><aside class="contents"><nav aria-label="${pl ? "Spis treści" : "Article contents"}"><h2>${pl ? "W tym poradniku" : "In this guide"}</h2><ul>${toc}</ul></nav></aside>
      <article class="prose">${guide.sections.map((s) => `<section id="${s.id}"><h2>${escapeHtml(s.heading)}</h2>${s.html}</section>`).join("")}
      <div class="article-action"><div>${icon(FileText, 24)}<strong>${escapeHtml(action.title)}</strong></div><a class="btn btn-primary" href="${escapeHtml(action.href)}">${escapeHtml(action.label)}</a></div></article></div>
      ${
        related.length === 0
          ? ""
          : `<section class="related"><h2>Related guides</h2><div>${related
              .map((g) => `<a href="${guidePath(g)}">${icon(BookOpen)} ${escapeHtml(g.title)}</a>`)
              .join("")}</div></section>`
      }
      </div></main>${
        guide.hasScreenshots
          ? `<dialog id="screenshot-viewer" class="screenshot-viewer" aria-label="Enlarged screenshot">
        <form method="dialog"><button class="screenshot-close" type="submit" aria-label="Close screenshot">${icon(X, 24)}</button></form>
        <img alt="">
      </dialog><script type="module" src="/site/screenshot-viewer.js"></script>`
          : ""
      }`,
    schema: {
      "@context": "https://schema.org",
      "@type": "Article",
      headline: guide.title,
      description: guide.description,
      articleSection: guide.topic,
      inLanguage: pl ? "pl" : "en",
      url: origin + path,
      mainEntityOfPage: origin + path,
      image: origin + (guide.image ?? "/squadbear-redact-social.png"),
      author: publisher,
      publisher,
    },
  });
}

export function renderPages() {
  const pages = new Map([
    ["/", home()],
    ["/guides/", directory()],
    [plPdf, articlePage(polishPdf, true)],
  ]);
  for (const guide of guides) pages.set(guidePath(guide), articlePage(guide));
  return pages;
}

export function renderAgentFiles() {
  const files = renderMarkdownGuides(origin);
  files.set("/agent-guide.md", agentInstructions);
  files.set(
    "/llms.txt",
    [
      "# SquadBear Redact",
      "",
      "> Free, open-source document redaction on your device. A person approves the copies an agent can review and restores names locally in the reply.",
      "",
      "## Start here",
      "",
      `- [Agent quickstart](${origin}/agent-guide.md): Start a review, work with the approved files and return an answer with its placeholders intact.`,
      `- [Guide directory](${origin}/guides/index.md): Choose a walkthrough by task or document type.`,
      "",
      "## Guides",
      "",
      ...guides.map((g) => `- [${g.title}](${origin}${guidePath(g)}index.md): ${g.description}`),
      "",
      "## Polski",
      "",
      `- [${polishPdf.title}](${origin}${plPdf}index.md): ${polishPdf.description}`,
      "",
    ].join("\n"),
  );
  return files;
}
