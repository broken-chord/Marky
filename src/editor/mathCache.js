import katex from 'katex';

const MAX_KATEX_CACHE = 1500;
const katexHtmlCache = new Map();

export function renderKatexCached(latex, displayMode = false) {
  const key = `${displayMode ? 'D:' : 'I:'}${latex}`;
  const hit = katexHtmlCache.get(key);
  if (hit !== undefined) {
    // Refresh LRU order
    katexHtmlCache.delete(key);
    katexHtmlCache.set(key, hit);
    return hit;
  }
  const html = katex.renderToString(latex, {
    displayMode,
    throwOnError: false,
    strict: false,
    trust: false
  });
  if (katexHtmlCache.size >= MAX_KATEX_CACHE) {
    const oldestKey = katexHtmlCache.keys().next().value;
    if (oldestKey !== undefined) katexHtmlCache.delete(oldestKey);
  }
  katexHtmlCache.set(key, html);
  return html;
}

export function hasCachedKatex(latex, displayMode = false) {
  return katexHtmlCache.has(`${displayMode ? 'D:' : 'I:'}${latex}`);
}
