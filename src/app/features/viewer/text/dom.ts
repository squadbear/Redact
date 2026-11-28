// DOM <-> document offset mapping for the text view. Every rendered text piece is a <span data-o="offset">.
const SEL = "[data-o]";

function hostOffset(el: Element): number {
  return Number(el.getAttribute("data-o"));
}

/** Document offset of a DOM boundary point (from a Selection / Range), or null outside mapped text. */
export function domPointToOffset(node: Node, offset: number): number | null {
  if (node.nodeType === Node.TEXT_NODE) {
    const host = node.parentElement?.closest(SEL);
    if (!host) return null;
    // Text before this node inside the same host (a host normally has exactly one text node).
    let before = 0;
    for (let n = node.previousSibling; n; n = n.previousSibling) before += n.textContent?.length ?? 0;
    return hostOffset(host) + before + offset;
  }
  if (!(node instanceof Element)) return null;
  const own = node.closest(SEL);
  if (own) return hostOffset(own) + (offset > 0 ? (own.textContent?.length ?? 0) : 0);
  const child = node.childNodes[offset];
  if (child) {
    const first =
      child instanceof Element
        ? child.matches(SEL)
          ? child
          : child.querySelector(SEL)
        : (child.parentElement?.closest(SEL) ?? null);
    if (first) return hostOffset(first);
  }
  // Boundary after the last child: end of the last mapped piece before it.
  const all = node.querySelectorAll(SEL);
  const last = all[Math.min(all.length, offset) - 1] ?? all[all.length - 1];
  return last ? hostOffset(last) + (last.textContent?.length ?? 0) : null;
}

/** DOM point for a document offset inside `root` (searches rendered pieces only). */
export function offsetToDomPoint(root: ParentNode, offset: number, preferEnd = false): [Node, number] | null {
  const hosts = root.querySelectorAll<HTMLElement>(SEL);
  let best: [Node, number] | null = null;
  for (const h of hosts) {
    const o = hostOffset(h);
    const t = h.firstChild;
    if (!t || t.nodeType !== Node.TEXT_NODE) continue;
    const len = t.textContent?.length ?? 0;
    if (offset >= o && (offset < o + len || (preferEnd && offset === o + len))) return [t, offset - o];
    if (o + len <= offset) best = [t, len];
  }
  return best;
}

/** Range over [start, end) if both ends are rendered under `root`. */
export function rangeForOffsets(root: ParentNode, start: number, end: number): Range | null {
  const a = offsetToDomPoint(root, start);
  const b = offsetToDomPoint(root, end, true);
  if (!a || !b) return null;
  const r = document.createRange();
  r.setStart(a[0], a[1]);
  r.setEnd(b[0], b[1]);
  return r;
}

/** Temporarily highlights a DOM range with the CSS Custom Highlight API (no DOM mutation); no-op if unsupported. */
export function flashRange(r: Range, ms = 1500): void {
  const reg = (globalThis.CSS as { highlights?: HighlightRegistry } | undefined)?.highlights;
  if (!reg || typeof Highlight === "undefined") return;
  const hl = new Highlight(r);
  reg.set("pii-flash", hl);
  setTimeout(() => {
    if (reg.get("pii-flash") === hl) reg.delete("pii-flash");
  }, ms);
}
