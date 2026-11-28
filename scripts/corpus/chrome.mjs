// Playwright/Chromium helpers: measuring blocks, printing PDFs, rendering "scanned" page images.
import { chromium } from "playwright";
import { blockHtml, docHtml, MM, mainHeightMm } from "./render-html.mjs";

export class Chrome {
  async start() {
    this.browser = await chromium.launch({ headless: true });
    this.ctx = await this.browser.newContext({ viewport: { width: 1000, height: 1400 } });
    this.page = await this.ctx.newPage();
    await this.page.emulateMedia({ media: "print" });
  }
  async stop() {
    await this.browser?.close();
  }

  /** Measure blocks laid out at content width. Returns per-block {h} or {headH,rowHs,mb}. */
  async measure(st, blocks, lang) {
    const inner = `<div class="measure">${blocks.map((b, i) => (b.type === "pagebreak" ? `<div data-i="${i}" class="pb"></div>` : blockHtml(b, ` data-i="${i}"`))).join("\n")}</div>`;
    await this.page.setContent(docHtml(st, inner, { lang }), { waitUntil: "load" });
    await this.page.evaluate(() => document.fonts.ready);
    return this.page.evaluate(() =>
      [...document.querySelectorAll(".measure > [data-i]")].map((el) => {
        const mb = parseFloat(getComputedStyle(el).marginBottom) || 0;
        if (el.tagName === "TABLE") {
          const head = el.querySelector("thead tr");
          return {
            table: true,
            headH: head ? head.getBoundingClientRect().height : 0,
            rowHs: [...el.querySelectorAll("tbody > tr")].map((r) => r.getBoundingClientRect().height),
            mb: mb + 2,
          };
        }
        return { h: el.getBoundingClientRect().height + mb };
      }),
    );
  }

  capacityPx(st) {
    return mainHeightMm(st) * MM - 3 * MM - 4;
  }

  /** Load final HTML, assert no page overflows, print PDF. */
  async pdf(html, { check = true } = {}) {
    await this.page.setContent(html, { waitUntil: "load" });
    await this.page.evaluate(() => document.fonts.ready);
    if (check) {
      const bad = await this.page.evaluate(() =>
        [...document.querySelectorAll(".page .main")]
          .map((m, i) => ({ i: i + 1, sh: m.scrollHeight, ch: m.clientHeight, sw: m.scrollWidth, cw: m.clientWidth }))
          .filter((x) => x.sh > x.ch + 1 || x.sw > x.cw + 1),
      );
      if (bad.length) throw new Error("page overflow: " + JSON.stringify(bad.slice(0, 5)));
    }
    return this.page.pdf({
      format: "A4",
      printBackground: true,
      preferCSSPageSize: true,
      margin: { top: 0, right: 0, bottom: 0, left: 0 },
    });
  }

  /** Screenshot selected pages (1-based) as JPEG "scans". */
  async scans(html, pageNums, { scale = 2, quality = 72 } = {}) {
    const ctx = await this.browser.newContext({ viewport: { width: 800, height: 1123 }, deviceScaleFactor: scale });
    const pg = await ctx.newPage();
    await pg.emulateMedia({ media: "print" });
    await pg.setContent(html.replace('<body class="', '<body class="scan '), { waitUntil: "load" });
    await pg.evaluate(() => document.fonts.ready);
    const out = {};
    const sections = await pg.$$("section.page");
    for (const n of pageNums) out[n] = await sections[n - 1].screenshot({ type: "jpeg", quality });
    await ctx.close();
    return out;
  }
}
