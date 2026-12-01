export function screenshot(file, width, height, alt, caption) {
  return `<figure><button class="guide-screenshot" type="button" disabled aria-label="Enlarge screenshot. ${alt}" aria-haspopup="dialog" aria-controls="screenshot-viewer"><img src="/site/walkthrough/${file}" width="${width}" height="${height}" loading="lazy" decoding="async" alt="${alt}"></button><figcaption>${caption}</figcaption></figure>`;
}
