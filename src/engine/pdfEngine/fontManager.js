import * as opentypeNs from 'opentype.js';
import { StandardFonts } from 'pdf-lib';
import { WIN_ANSI_REVERSE } from './contentStreamCodec.js';

const opentype = typeof opentypeNs.parse === 'function' ? opentypeNs : opentypeNs.default;

// Lazy HarfBuzz WASM loader so initial boot stays fast and Node/browser both work seamlessly
let hbModulePromise = null;
async function loadHarfBuzz() {
  if (!hbModulePromise) {
    hbModulePromise = import('harfbuzzjs').catch(() => null);
  }
  return hbModulePromise;
}

// Accurate Standard-14 width ratio tables (units per 1000 em) as baseline when FontFile isn't embedded
const HELVETICA_WIDTHS = {
  ' ': 278, '!': 278, '"': 355, '#': 556, '$': 556, '%': 889, '&': 667, "'": 191,
  '(': 333, ')': 333, '*': 389, '+': 584, ',': 278, '-': 333, '.': 278, '/': 278,
  '0': 556, '1': 556, '2': 556, '3': 556, '4': 556, '5': 556, '6': 556, '7': 556,
  '8': 556, '9': 556, ':': 278, ';': 278, '<': 584, '=': 584, '>': 584, '?': 556,
  '@': 1015, A: 667, B: 667, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722,
  I: 278, J: 500, K: 667, L: 556, M: 833, N: 722, O: 778, P: 667, Q: 778,
  R: 722, S: 667, T: 611, U: 722, V: 667, W: 944, X: 667, Y: 667, Z: 611,
  '[': 278, '\\': 278, ']': 278, '^': 469, '_': 556, '`': 333, a: 556, b: 556,
  c: 500, d: 556, e: 556, f: 278, g: 556, h: 556, i: 222, j: 222, k: 500,
  l: 222, m: 833, n: 556, o: 556, p: 556, q: 556, r: 333, s: 500, t: 278,
  u: 556, v: 500, w: 722, x: 500, y: 500, z: 500, '{': 334, '|': 260, '}': 334, '~': 584
};

const TIMES_WIDTHS = {
  ' ': 250, '!': 333, '"': 408, '#': 500, '$': 500, '%': 833, '&': 778, "'": 180,
  '(': 333, ')': 333, '*': 500, '+': 564, ',': 250, '-': 333, '.': 250, '/': 278,
  '0': 500, '1': 500, '2': 500, '3': 500, '4': 500, '5': 500, '6': 500, '7': 500,
  '8': 500, '9': 500, ':': 278, ';': 278, '<': 564, '=': 564, '>': 564, '?': 444,
  '@': 921, A: 722, B: 667, C: 667, D: 722, E: 611, F: 556, G: 722, H: 722,
  I: 333, J: 389, K: 722, L: 611, M: 889, N: 722, O: 722, P: 556, Q: 722,
  R: 667, S: 556, T: 611, U: 722, V: 722, W: 944, X: 722, Y: 722, Z: 611,
  '[': 333, '\\': 278, ']': 333, '^': 469, '_': 500, '`': 333, a: 444, b: 500,
  c: 444, d: 500, e: 444, f: 333, g: 500, h: 500, i: 278, j: 278, k: 500,
  l: 278, m: 778, n: 500, o: 500, p: 500, q: 500, r: 333, s: 389, t: 278,
  u: 500, v: 500, w: 722, x: 500, y: 500, z: 444, '{': 480, '|': 200, '}': 480, '~': 541
};

export function inferFamilyStyle(baseFont = '') {
  const desc = String(baseFont || '');
  const family = /mono|courier|consolas/i.test(desc)
    ? 'Courier'
    : /times|georgia|garamond|palatino|cambria|minion|serif/i.test(desc)
      ? 'Times Roman'
      : 'Helvetica';
  const bold = /bold|black|heavy|demi|semibold/i.test(desc);
  const italic = /italic|oblique|slanted/i.test(desc);
  return { family, bold, italic };
}

export function standardFontEnum(family, bold, italic) {
  if (family === 'Times Roman') {
    if (bold && italic) return StandardFonts.TimesRomanBoldItalic;
    if (bold) return StandardFonts.TimesRomanBold;
    if (italic) return StandardFonts.TimesRomanItalic;
    return StandardFonts.TimesRoman;
  }
  if (family === 'Courier') {
    if (bold && italic) return StandardFonts.CourierBoldOblique;
    if (bold) return StandardFonts.CourierBold;
    if (italic) return StandardFonts.CourierOblique;
    return StandardFonts.Courier;
  }
  if (bold && italic) return StandardFonts.HelveticaBoldOblique;
  if (bold) return StandardFonts.HelveticaBold;
  if (italic) return StandardFonts.HelveticaOblique;
  return StandardFonts.Helvetica;
}

export function detectDirection(text) {
  // Detect RTL scripts (Hebrew, Arabic, Syriac, Thaana, etc.)
  return /[\u0591-\u07FF\uFB1D-\uFDFD\uFE70-\uFEFC]/.test(String(text || '')) ? 'rtl' : 'ltr';
}

export class FontManager {
  constructor() {
    this.otCache = new Map();     // cacheKey -> opentype.Font | null
    this.hbCache = new Map();     // cacheKey -> { hb, blob, face, font, unitsPerEm } | null
    this.glyphCache = new Map();  // measureKey -> number
    this.fallbackFontBytes = null; // optional user/bundled Unicode TTF/OTF bytes
    this.fallbackFontName = null;
  }

  registerUnicodeFallbackFont(bytes, name = 'UnicodeFallback') {
    this.fallbackFontBytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    this.fallbackFontName = name;
    this.otCache.delete('__fallback__');
    this.hbCache.delete('__fallback__');
  }

  _cacheKey(fontInfo) {
    if (!fontInfo) return '__default__';
    return `${fontInfo.resourceName || ''}:${fontInfo.baseFont || ''}:${fontInfo.fontFileBytes?.length || 0}`;
  }

  getOpenTypeFont(fontInfo) {
    const key = fontInfo ? this._cacheKey(fontInfo) : '__fallback__';
    if (this.otCache.has(key)) return this.otCache.get(key);
    const bytes = fontInfo?.fontFileBytes || (key === '__fallback__' ? this.fallbackFontBytes : null);
    if (!bytes || !bytes.length) {
      this.otCache.set(key, null);
      return null;
    }
    try {
      const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      const parsed = opentype.parse(ab);
      this.otCache.set(key, parsed);
      return parsed;
    } catch {
      this.otCache.set(key, null);
      return null;
    }
  }

  async getHarfBuzzFont(fontInfo) {
    const key = fontInfo ? this._cacheKey(fontInfo) : '__fallback__';
    if (this.hbCache.has(key)) return this.hbCache.get(key);
    const bytes = fontInfo?.fontFileBytes || (key === '__fallback__' ? this.fallbackFontBytes : null);
    if (!bytes || !bytes.length) {
      this.hbCache.set(key, null);
      return null;
    }
    const hb = await loadHarfBuzz();
    if (!hb?.Blob || !hb?.Face || !hb?.Font || !hb?.Buffer || !hb?.shape) {
      this.hbCache.set(key, null);
      return null;
    }
    try {
      const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      const blob = new hb.Blob(ab);
      const face = new hb.Face(blob);
      const font = new hb.Font(face);
      const ot = this.getOpenTypeFont(fontInfo);
      const unitsPerEm = face.upem || ot?.unitsPerEm || 1000;
      const entry = { hb, blob, face, font, unitsPerEm };
      this.hbCache.set(key, entry);
      return entry;
    } catch {
      this.hbCache.set(key, null);
      return null;
    }
  }

  /**
   * Shapes text via HarfBuzz WASM when an embedded TTF/OTF stream exists, returning per-glyph advances/offsets.
   */
  async shapeText(text, { fontInfo = null, fontSize = 12, charSpacing = 0, wordSpacing = 0, horizScale = 100 } = {}) {
    const str = String(text || '');
    const direction = detectDirection(str);
    const hbEntry = await this.getHarfBuzzFont(fontInfo);
    if (hbEntry) {
      const { hb, font, unitsPerEm } = hbEntry;
      const buf = new hb.Buffer();
      buf.addText(str);
      buf.guessSegmentProperties();
      hb.shape(font, buf);
      const infos = buf.getGlyphInfos();
      const positions = buf.getGlyphPositions();
      const scale = (fontSize / unitsPerEm) * (horizScale / 100);
      let total = 0;
      const glyphs = infos.map((info, i) => {
        const pos = positions[i];
        const ch = str[info.cluster] || '';
        const extra = charSpacing + (ch === ' ' ? wordSpacing : 0);
        const adv = pos.xAdvance * scale + extra * (horizScale / 100);
        total += adv;
        return {
          glyphId: info.codepoint,
          cluster: info.cluster,
          xAdvance: adv,
          xOffset: pos.xOffset * scale,
          yOffset: pos.yOffset * scale
        };
      });
      buf.destroy?.();
      return { glyphs, width: total, direction, engine: 'harfbuzz' };
    }

    // Fallback to OpenType.js / PDF font /Widths / Standard-14 metric table (still real glyph metrics!)
    const width = this.measureText(str, { fontInfo, fontSize, charSpacing, wordSpacing, horizScale });
    return { glyphs: [], width, direction, engine: this.getOpenTypeFont(fontInfo) ? 'opentype' : 'pdf-widths' };
  }

  getFontMetrics(fontInfo, fontSize = 12) {
    const ot = this.getOpenTypeFont(fontInfo);
    if (ot) {
      const scale = fontSize / (ot.unitsPerEm || 1000);
      return {
        ascent: ot.ascender * scale,
        descent: ot.descender * scale,
        lineHeight: (ot.ascender - ot.descender + (ot.tables?.hhea?.lineGap || 0)) * scale
      };
    }
    const ascent = ((fontInfo?.ascent ?? 800) / 1000) * fontSize;
    const descent = ((fontInfo?.descent ?? -200) / 1000) * fontSize;
    return {
      ascent,
      descent,
      lineHeight: Math.max(fontSize * 1.15, (ascent - descent) * 1.15)
    };
  }

  /**
   * Measures text width using OpenType.js glyph advances + kerning, PDF /Widths, or Standard-14 tables.
   */
  measureText(text, { fontInfo = null, fontSize = 12, fontFamily = null, charSpacing = 0, wordSpacing = 0, horizScale = 100 } = {}) {
    const str = String(text || '');
    if (!str) return 0;
    const key = `${this._cacheKey(fontInfo)}|${fontFamily || ''}|${fontSize}|${charSpacing}|${wordSpacing}|${horizScale}|${str}`;
    if (this.glyphCache.has(key)) return this.glyphCache.get(key);

    let rawWidth = 0;
    const ot = this.getOpenTypeFont(fontInfo);
    const scaleFactor = horizScale / 100;

    if (ot && ot.unitsPerEm) {
      const scale = fontSize / ot.unitsPerEm;
      const glyphs = ot.stringToGlyphs(str);
      for (let i = 0; i < glyphs.length; i++) {
        const g = glyphs[i];
        let adv = (g.advanceWidth || 0) * scale;
        if (i < glyphs.length - 1) {
          adv += ot.getKerningValue(g, glyphs[i + 1]) * scale;
        }
        rawWidth += adv + charSpacing;
        if (str[i] === ' ') rawWidth += wordSpacing;
      }
    } else if (fontInfo?.widths && fontInfo.widths.size > 0 && !fontInfo.isComposite) {
      for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        const code = fontInfo.diffUnicodeToCode?.get(ch) ?? WIN_ANSI_REVERSE.get(ch) ?? ch.charCodeAt(0);
        const w = fontInfo.widths.get(code) ?? fontInfo.missingWidth ?? 500;
        rawWidth += (w / 1000) * fontSize + charSpacing;
        if (ch === ' ') rawWidth += wordSpacing;
      }
    } else {
      const inferred = fontFamily || inferFamilyStyle(fontInfo?.baseFont || '').family;
      const table = inferred === 'Times Roman' ? TIMES_WIDTHS : inferred === 'Courier' ? null : HELVETICA_WIDTHS;
      for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        const w = inferred === 'Courier' ? 600 : (table[ch] ?? (fontInfo?.isComposite ? 600 : 520));
        rawWidth += (w / 1000) * fontSize + charSpacing;
        if (ch === ' ') rawWidth += wordSpacing;
      }
    }

    const total = Math.max(0, rawWidth * scaleFactor);
    if (this.glyphCache.size > 4000) this.glyphCache.clear();
    this.glyphCache.set(key, total);
    return total;
  }

  /**
   * Checks whether an existing PDF font resource can encode every character of `text`.
   * Reports missing characters explicitly so ContentEditor can pick a fallback + notify the user.
   */
  checkGlyphCoverage(text, fontInfo) {
    const str = String(text || '');
    const missing = [];
    if (!fontInfo) return { canEncodeAll: true, missing, useFallback: false, reason: null };

    // Embedded subset/composite font with /ToUnicode: verify each character exists in inverse map
    if (fontInfo.isComposite && fontInfo.toUnicode?.unicodeToCode?.size) {
      for (const ch of str) {
        if (ch === '\n' || ch === '\r') continue;
        if (!fontInfo.toUnicode.unicodeToCode.has(ch) && !missing.includes(ch)) {
          missing.push(ch);
        }
      }
      if (missing.length) {
        const unencodableInWinAnsi = missing.filter(ch => !WIN_ANSI_REVERSE.has(ch));
        const hasUnicodeFallback = Boolean(this.fallbackFontBytes);
        const willLoseGlyphs = unencodableInWinAnsi.length > 0 && !hasUnicodeFallback;
        return {
          canEncodeAll: false,
          missing,
          unencodableInFallback: willLoseGlyphs ? unencodableInWinAnsi : [],
          useFallback: true,
          reason: willLoseGlyphs
            ? `Subset font "${fontInfo.cleanBaseFont || fontInfo.baseFont}" is missing ${missing.length} glyph(s) (${missing.slice(0, 6).join(', ')}). No Unicode fallback TTF/OTF is loaded, so (${unencodableInWinAnsi.slice(0, 6).join(', ')}) cannot be encoded natively without replacing them with "?".`
            : `Subset font "${fontInfo.cleanBaseFont || fontInfo.baseFont}" is missing ${missing.length} glyph(s) (${missing.slice(0, 6).join(', ')}). A fallback font will be used.`
        };
      }
      return { canEncodeAll: true, missing: [], unencodableInFallback: [], useFallback: false, reason: null };
    }

    // Simple font: check /ToUnicode, /Differences, or WinAnsi
    for (const ch of str) {
      if (ch === '\n' || ch === '\r') continue;
      const inToUni = fontInfo.toUnicode?.unicodeToCode?.has(ch);
      const inDiff = fontInfo.diffUnicodeToCode?.has(ch);
      const inWinAnsi = WIN_ANSI_REVERSE.has(ch);
      if (fontInfo.isSubset && fontInfo.widths?.size && inWinAnsi) {
        const code = fontInfo.diffUnicodeToCode?.get(ch) ?? WIN_ANSI_REVERSE.get(ch);
        const width = fontInfo.widths.get(code);
        const isZeroWidthStub = width === 0 && !/\s/.test(ch);
        if ((!fontInfo.widths.has(code) || isZeroWidthStub) && !inToUni && !missing.includes(ch)) {
          missing.push(ch);
          continue;
        }
      }
      if (!inToUni && !inDiff && !inWinAnsi && !missing.includes(ch)) {
        missing.push(ch);
      }
    }

    if (missing.length) {
      const unencodableInWinAnsi = missing.filter(ch => !WIN_ANSI_REVERSE.has(ch));
      const hasUnicodeFallback = Boolean(this.fallbackFontBytes);
      const willLoseGlyphs = unencodableInWinAnsi.length > 0 && !hasUnicodeFallback;
      return {
        canEncodeAll: false,
        missing,
        unencodableInFallback: willLoseGlyphs ? unencodableInWinAnsi : [],
        useFallback: true,
        reason: willLoseGlyphs
          ? `Font "${fontInfo.cleanBaseFont || fontInfo.baseFont}" cannot encode ${missing.length} character(s) (${missing.slice(0, 6).join(', ')}). No Unicode fallback TTF/OTF is loaded, so (${unencodableInWinAnsi.slice(0, 6).join(', ')}) cannot be encoded natively without replacing them with "?".`
          : `Font "${fontInfo.cleanBaseFont || fontInfo.baseFont}" cannot encode ${missing.length} character(s) (${missing.slice(0, 6).join(', ')}). A fallback font will be used.`
      };
    }
    return { canEncodeAll: true, missing: [], unencodableInFallback: [], useFallback: false, reason: null };
  }

  /**
   * Encodes text to PDF string bytes for an existing font resource (when checkGlyphCoverage passed).
   */
  encodeTextForFont(text, fontInfo) {
    const str = String(text || '');
    const isTwoByte = Boolean(fontInfo?.isComposite || fontInfo?.toUnicode?.isTwoByte);
    const bytes = [];

    for (const ch of str) {
      if (isTwoByte && fontInfo?.toUnicode?.unicodeToCode?.has(ch)) {
        const entry = fontInfo.toUnicode.unicodeToCode.get(ch);
        const hex = entry.codeHex.padStart(4, '0');
        bytes.push(parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16));
      } else if (fontInfo?.diffUnicodeToCode?.has(ch)) {
        bytes.push(fontInfo.diffUnicodeToCode.get(ch) & 0xff);
      } else if (WIN_ANSI_REVERSE.has(ch)) {
        bytes.push(WIN_ANSI_REVERSE.get(ch) & 0xff);
      } else {
        bytes.push(0x3f); // '?'
      }
    }

    return {
      bytes: new Uint8Array(bytes),
      useHex: isTwoByte
    };
  }

  dispose() {
    for (const entry of this.hbCache.values()) {
      try {
        entry?.font?.destroy?.();
        entry?.face?.destroy?.();
        entry?.blob?.destroy?.();
      } catch {
        // Ignore WASM cleanup failures
      }
    }
    this.hbCache.clear();
    this.otCache.clear();
    this.glyphCache.clear();
  }
}
