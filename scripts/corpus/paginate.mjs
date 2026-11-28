// Generic greedy paginator shared by the Chrome (measured in-browser) and pdfkit (measured with pdfkit) paths.
//
// items: [{ kind:"block", h, keepNext?, breakBefore?, ref } | { kind:"table", headH, rowHs:[...], marginB, ref, header }]
// Returns pages: [[{ ref, rows?:[start,end) }]]  (rows index into the table's DATA rows, header excluded)
export function paginate(items, cap) {
  const pages = [[]];
  let used = 0;
  const newPage = () => {
    pages.push([]);
    used = 0;
  };
  const firstChunkH = (it) =>
    it.kind === "table" ? (it.header ? it.headH : 0) + (it.rowHs[0] ?? 0) + it.marginB : it.h;
  for (let idx = 0; idx < items.length; idx++) {
    const it = items[idx];
    if (it.breakBefore && pages.at(-1).length) newPage();
    if (it.kind === "block") {
      if (it.h > cap)
        throw new Error(
          `block taller than a page (${Math.round(it.h)} > ${Math.round(cap)}): ${String(it.debug ?? "").slice(0, 80)}`,
        );
      let need = it.h;
      if (it.keepNext && items[idx + 1] && !items[idx + 1].breakBefore)
        need += Math.min(firstChunkH(items[idx + 1]), cap / 3);
      if (used + need > cap && pages.at(-1).length) newPage();
      pages.at(-1).push({ ref: it.ref });
      used += it.h;
    } else {
      const head = it.header ? it.headH : 0;
      let i = 0;
      while (i < it.rowHs.length) {
        let j = i,
          h = head;
        while (j < it.rowHs.length && used + h + it.rowHs[j] + it.marginB <= cap) {
          h += it.rowHs[j];
          j++;
        }
        if (j === i) {
          if (pages.at(-1).length) {
            newPage();
            continue;
          }
          throw new Error(`table row taller than a page`);
        }
        pages.at(-1).push({ ref: it.ref, rows: [i, j] });
        used += h + it.marginB;
        i = j;
        if (i < it.rowHs.length) newPage();
      }
      if (it.rowHs.length === 0) {
        pages.at(-1).push({ ref: it.ref, rows: [0, 0] });
        used += head + it.marginB;
      }
    }
  }
  if (pages.length > 1 && pages.at(-1).length === 0) pages.pop();
  return pages;
}

/** Materialize paginated refs into per-page block lists (tables split into chunks with header repeated). */
export function materialize(pages) {
  return pages.map((pg) =>
    pg.map(({ ref, rows }) => {
      if (!rows) return ref;
      const data = ref.header ? ref.rows.slice(1) : ref.rows;
      const chunk = data.slice(rows[0], rows[1]);
      return { ...ref, rows: ref.header ? [ref.rows[0], ...chunk] : chunk, continued: rows[0] > 0 };
    }),
  );
}

/** Largest k such that pages(body[0..k] + tail) <= target, by binary search (pagination is monotone in k). */
export function fitToPages(target, nBody, pagesFor) {
  let lo = 0,
    hi = nBody;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (pagesFor(mid) <= target) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
