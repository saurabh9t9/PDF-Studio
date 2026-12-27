import * as pdfjsLib from 'pdfjs-dist';

const pdfProxyCache = new Map();
const imageCache = new Map();

function proxyKey(source) {
  return `${source.id}:${source.revision || 0}`;
}

export function getCachedPdfDocument(source) {
  const key = proxyKey(source);
  if (pdfProxyCache.has(key)) {
    return pdfProxyCache.get(key);
  }
  const bytes = source.bytes instanceof Uint8Array
    ? source.bytes.slice()
    : new Uint8Array(source.bytes.slice(0));
  const promise = pdfjsLib.getDocument({ data: bytes }).promise.catch(error => {
    pdfProxyCache.delete(key);
    throw error;
  });
  pdfProxyCache.set(key, promise);
  return promise;
}

export async function invalidatePdfDocument(sourceId) {
  const prefix = `${sourceId}:`;
  for (const [key, promise] of pdfProxyCache.entries()) {
    if (!key.startsWith(prefix)) continue;
    pdfProxyCache.delete(key);
    try {
      const pdf = await promise;
      await pdf.destroy();
    } catch {
      // Ignore cleanup errors for failed document loads.
    }
  }
}

export async function clearPdfCache() {
  const entries = [...pdfProxyCache.values()];
  pdfProxyCache.clear();
  for (const promise of entries) {
    try {
      const pdf = await promise;
      await pdf.destroy();
    } catch {
      // Ignore cleanup errors.
    }
  }
  imageCache.clear();
}

export function getCachedImage(dataUrl, onLoad) {
  if (!dataUrl) return null;
  const cached = imageCache.get(dataUrl);
  if (cached) {
    if (!cached.complete && onLoad) {
      cached.addEventListener('load', onLoad, { once: true });
    }
    return cached;
  }
  const image = new Image();
  imageCache.set(dataUrl, image);
  if (onLoad) {
    image.addEventListener('load', onLoad, { once: true });
  }
  image.src = dataUrl;
  return image;
}

export function sanitizePdfText(value) {
  if (!value) return '';
  return String(value)
    .replace(/\u00a0/g, ' ')
    .replace(/[\u2018\u2019\u201a\u201b]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[\u2022\u2023\u25e6\u2043\u2219]/g, '-')
    .replace(/\t/g, '    ')
    .replace(/\r/g, '')
    // Keep printable Latin-1 / WinAnsi safe characters and newlines
    .replace(/[^\n\x20-\x7e\xa1-\xff]/g, '');
}
