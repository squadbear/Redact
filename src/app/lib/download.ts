/** Save a Blob via a temporary object URL. The URL is revoked after the click has been dispatched. */
export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.rel = "noopener";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Some browsers start the download asynchronously; revoking on the next task is enough.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Filename-safe slug ("Sprawa Kowalski / 2025" -> "sprawa-kowalski-2025"). */
export function slugify(name: string, fallback = "project"): string {
  const s = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ł/g, "l")
    .replace(/Ł/g, "L")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return s || fallback;
}
