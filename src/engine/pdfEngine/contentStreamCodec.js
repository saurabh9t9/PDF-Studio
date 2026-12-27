import { decodePDFRawStream } from 'pdf-lib';

// ==================== Affine Matrix Helpers ([a, b, c, d, e, f]) ====================
export const IDENTITY_MATRIX = [1, 0, 0, 1, 0, 0];

export function multiplyMatrix(m1, m2) {
  // Applies m2 first in local space, then m1 (matches PDF spec: CTM' = Tm × CTM)
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
  ];
}

export function applyMatrix(m, x, y) {
  return [
    m[0] * x + m[2] * y + m[4],
    m[1] * x + m[3] * y + m[5]
  ];
}

export function invertMatrix(m) {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-12) return [...IDENTITY_MATRIX];
  const inv = 1 / det;
  return [
    m[3] * inv,
    -m[1] * inv,
    -m[2] * inv,
    m[0] * inv,
    (m[2] * m[5] - m[3] * m[4]) * inv,
    (m[1] * m[4] - m[0] * m[5]) * inv
  ];
}

// ==================== Stream Decode Helpers ====================
export function bytesToLatin1(bytes) {
  let out = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return out;
}

export function latin1ToBytes(str) {
  const bytes = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    bytes[i] = str.charCodeAt(i) & 0xff;
  }
  return bytes;
}

export function readStreamBytes(pdfStream) {
  if (!pdfStream) return new Uint8Array(0);
  try {
    const decoded = decodePDFRawStream(pdfStream);
    return decoded.decode();
  } catch {
    if (pdfStream.contents instanceof Uint8Array) return pdfStream.contents.slice();
    return new Uint8Array(0);
  }
}

// ==================== PDF Content Stream Tokenizer & AST ====================
// Token types: 'number' | 'string' | 'hexstring' | 'name' | 'keyword' | 'array' | 'dict' | 'inline-image' | 'operator'

function isWhitespace(code) {
  return code === 0 || code === 9 || code === 10 || code === 12 || code === 13 || code === 32;
}

function isDelimiter(code) {
  // ( ) < > [ ] { } / %
  return (
    code === 40 || code === 41 || code === 60 || code === 62 ||
    code === 91 || code === 93 || code === 123 || code === 125 ||
    code === 47 || code === 37
  );
}

function decodeLiteralStringBytes(bytes, start) {
  let i = start + 1; // skip '('
  let depth = 1;
  const out = [];
  while (i < bytes.length && depth > 0) {
    const b = bytes[i++];
    if (b === 92 /* \ */ && i < bytes.length) {
      const next = bytes[i++];
      if (next === 110 /* n */) out.push(10);
      else if (next === 114 /* r */) out.push(13);
      else if (next === 116 /* t */) out.push(9);
      else if (next === 98 /* b */) out.push(8);
      else if (next === 102 /* f */) out.push(12);
      else if (next === 13 /* \r */) {
        if (bytes[i] === 10) i++;
      } else if (next === 10 /* \n */) {
        // line continuation
      } else if (next >= 48 && next <= 55 /* octal */) {
        let oct = String.fromCharCode(next);
        for (let k = 0; k < 2 && i < bytes.length && bytes[i] >= 48 && bytes[i] <= 55; k++) {
          oct += String.fromCharCode(bytes[i++]);
        }
        out.push(parseInt(oct, 8) & 0xff);
      } else {
        out.push(next);
      }
    } else if (b === 40 /* ( */) {
      depth++;
      out.push(b);
    } else if (b === 41 /* ) */) {
      depth--;
      if (depth > 0) out.push(b);
    } else {
      out.push(b);
    }
  }
  return { bytes: new Uint8Array(out), nextIndex: i };
}

function decodeHexStringBytes(bytes, start) {
  let i = start + 1; // skip '<'
  let hex = '';
  while (i < bytes.length && bytes[i] !== 62 /* > */) {
    const b = bytes[i++];
    if (!isWhitespace(b)) hex += String.fromCharCode(b);
  }
  if (i < bytes.length) i++; // skip '>'
  if (hex.length % 2 === 1) hex += '0';
  const out = new Uint8Array(hex.length / 2);
  for (let k = 0; k < out.length; k++) {
    out[k] = parseInt(hex.slice(k * 2, k * 2 + 2), 16) || 0;
  }
  return { bytes: out, nextIndex: i };
}

export function tokenizeContentStream(bytes) {
  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
  const tokens = [];
  let i = 0;

  const readToken = () => {
    while (i < input.length && isWhitespace(input[i])) i++;
    if (i >= input.length) return null;

    const b = input[i];
    // Comment
    if (b === 37 /* % */) {
      const start = i;
      while (i < input.length && input[i] !== 10 && input[i] !== 13) i++;
      return { type: 'comment', raw: bytesToLatin1(input.subarray(start, i)) };
    }
    // Literal string
    if (b === 40 /* ( */) {
      const start = i;
      const decoded = decodeLiteralStringBytes(input, i);
      i = decoded.nextIndex;
      return { type: 'string', bytes: decoded.bytes, raw: bytesToLatin1(input.subarray(start, i)) };
    }
    // Dict << ... >> or Hex string < ... >
    if (b === 60 /* < */) {
      const start = i;
      if (input[i + 1] === 60) {
        i += 2;
        const items = [];
        while (i < input.length) {
          while (i < input.length && isWhitespace(input[i])) i++;
          if (input[i] === 62 && input[i + 1] === 62) {
            i += 2;
            break;
          }
          const sub = readToken();
          if (!sub) break;
          if (sub.type !== 'comment') items.push(sub);
        }
        return { type: 'dict', value: items, raw: bytesToLatin1(input.subarray(start, i)) };
      }
      const decoded = decodeHexStringBytes(input, i);
      i = decoded.nextIndex;
      return { type: 'hexstring', bytes: decoded.bytes, raw: bytesToLatin1(input.subarray(start, i)) };
    }
    // Array [ ... ]
    if (b === 91 /* [ */) {
      i++;
      const items = [];
      while (i < input.length) {
        while (i < input.length && isWhitespace(input[i])) i++;
        if (input[i] === 93 /* ] */) {
          i++;
          break;
        }
        const sub = readToken();
        if (!sub) break;
        if (sub.type !== 'comment') items.push(sub);
      }
      return { type: 'array', value: items };
    }
    // Name /Foo
    if (b === 47 /* / */) {
      const start = i++;
      while (i < input.length && !isWhitespace(input[i]) && !isDelimiter(input[i])) i++;
      const rawName = bytesToLatin1(input.subarray(start + 1, i));
      const decoded = rawName.replace(/#([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
      return { type: 'name', value: decoded, raw: `/${rawName}` };
    }
    // Stray closing delimiter
    if (isDelimiter(b)) {
      const start = i++;
      return { type: 'keyword', value: bytesToLatin1(input.subarray(start, i)) };
    }
    // Regular token (number, keyword, operator)
    const start = i;
    while (i < input.length && !isWhitespace(input[i]) && !isDelimiter(input[i])) i++;
    const word = bytesToLatin1(input.subarray(start, i));

    // Inline image: BI ... ID <binary> EI
    if (word === 'BI') {
      while (i < input.length) {
        const ch = input[i];
        if (
          ch === 73 /* I */ && input[i + 1] === 68 /* D */ &&
          (isWhitespace(input[i + 2]) || i + 2 >= input.length) &&
          (i === 0 || isWhitespace(input[i - 1]) || isDelimiter(input[i - 1]))
        ) {
          i += 2;
          if (i < input.length && isWhitespace(input[i])) i++;
          break;
        }
        i++;
      }
      while (i < input.length) {
        if (
          input[i] === 69 /* E */ && input[i + 1] === 73 /* I */ &&
          (i === 0 || isWhitespace(input[i - 1])) &&
          (i + 2 >= input.length || isWhitespace(input[i + 2]) || isDelimiter(input[i + 2]))
        ) {
          i += 2;
          break;
        }
        i++;
      }
      return { type: 'inline-image', raw: bytesToLatin1(input.subarray(start, i)) };
    }

    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
      return { type: 'number', value: Number(word), raw: word };
    }
    return { type: 'keyword', value: word };
  };

  let tok;
  while ((tok = readToken()) !== null) {
    if (tok.type === 'comment') continue;
    tokens.push(tok);
  }
  return tokens;
}

export function parseContentOperators(bytes) {
  const tokens = tokenizeContentStream(bytes);
  const operators = [];
  let operands = [];

  for (const tok of tokens) {
    if (tok.type === 'inline-image') {
      operators.push({ op: 'INLINE_IMAGE', args: [], raw: tok.raw, index: operators.length });
      operands = [];
      continue;
    }
    if (
      tok.type === 'keyword' &&
      tok.value !== 'true' && tok.value !== 'false' && tok.value !== 'null'
    ) {
      operators.push({ op: tok.value, args: operands, index: operators.length });
      operands = [];
    } else {
      operands.push(tok);
    }
  }
  return operators;
}

export function formatPdfNumber(num) {
  if (!Number.isFinite(num)) return '0';
  const rounded = Math.abs(num) < 1e-6 ? 0 : Number(num.toFixed(4));
  return String(rounded);
}

export function encodeLiteralString(bytes) {
  let out = '(';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 40 /* ( */ || b === 41 /* ) */ || b === 92 /* \ */) {
      out += `\\${String.fromCharCode(b)}`;
    } else if (b === 10) {
      out += '\\n';
    } else if (b === 13) {
      out += '\\r';
    } else if (b === 9) {
      out += '\\t';
    } else if (b < 32 || b > 126) {
      out += `\\${b.toString(8).padStart(3, '0')}`;
    } else {
      out += String.fromCharCode(b);
    }
  }
  return `${out})`;
}

export function encodeHexString(bytes) {
  let out = '<';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0').toUpperCase();
  }
  return `${out}>`;
}

export function serializeToken(tok) {
  if (!tok) return '';
  if (tok.type === 'number') return formatPdfNumber(tok.value);
  if (tok.type === 'name') return tok.raw || `/${tok.value}`;
  if (tok.type === 'string') return encodeLiteralString(tok.bytes || latin1ToBytes(tok.value || ''));
  if (tok.type === 'hexstring') return encodeHexString(tok.bytes || new Uint8Array(0));
  if (tok.type === 'array') return `[${(tok.value || []).map(serializeToken).join(' ')}]`;
  if (tok.type === 'dict') return tok.raw || `<<${(tok.value || []).map(serializeToken).join(' ')}>>`;
  if (tok.type === 'keyword') return tok.value;
  return tok.raw || '';
}

export function serializeOperators(operators) {
  const lines = [];
  for (const entry of operators) {
    if (!entry || entry.deleted) continue;
    if (entry.op === 'INLINE_IMAGE') {
      lines.push(entry.raw || '');
      continue;
    }
    const argsStr = (entry.args || []).map(serializeToken).join(' ');
    lines.push(argsStr ? `${argsStr} ${entry.op}` : entry.op);
  }
  return latin1ToBytes(`${lines.join('\n')}\n`);
}

// ==================== PDF /ToUnicode CMap Parser ====================
function hexToUnicode(hex) {
  const clean = hex.replace(/\s+/g, '');
  if (!clean) return '';
  let out = '';
  for (let i = 0; i < clean.length; i += 4) {
    const chunk = clean.slice(i, i + 4);
    if (chunk.length === 4) {
      out += String.fromCharCode(parseInt(chunk, 16));
    } else if (chunk.length === 2) {
      out += String.fromCharCode(parseInt(chunk, 16));
    }
  }
  return out;
}

export function parseToUnicodeCMap(bytes) {
  const text = bytesToLatin1(bytes);
  const codeToUnicode = new Map();
  const unicodeToCode = new Map();
  let codeByteLengths = new Set();

  // bfchar entries: <0003> <0020>
  const bfCharBlocks = text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g);
  for (const block of bfCharBlocks) {
    const pairs = block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g);
    for (const pair of pairs) {
      const codeHex = pair[1].toUpperCase();
      const unicode = hexToUnicode(pair[2]);
      codeByteLengths.add(codeHex.length / 2);
      const codeNum = parseInt(codeHex, 16);
      codeToUnicode.set(codeHex, unicode);
      if (unicode && !unicodeToCode.has(unicode)) {
        unicodeToCode.set(unicode, { codeHex, codeNum, byteLen: codeHex.length / 2 });
      }
    }
  }

  // bfrange entries: <start> <end> <unicodeStart> or <start> <end> [<u1> <u2> ...]
  const bfRangeBlocks = text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g);
  for (const block of bfRangeBlocks) {
    const rangeMatches = block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]+)>|\[([^\]]*)\])/g);
    for (const m of rangeMatches) {
      const startHex = m[1].toUpperCase();
      const byteLen = startHex.length / 2;
      codeByteLengths.add(byteLen);
      const startCode = parseInt(startHex, 16);
      const endCode = parseInt(m[2], 16);
      const maxSpan = Math.min(endCode - startCode, 2048);

      if (m[3]) {
        const dstStart = parseInt(m[3], 16);
        for (let offset = 0; offset <= maxSpan; offset++) {
          const codeNum = startCode + offset;
          const codeHex = codeNum.toString(16).toUpperCase().padStart(byteLen * 2, '0');
          const unicode = String.fromCodePoint(dstStart + offset);
          codeToUnicode.set(codeHex, unicode);
          if (unicode && !unicodeToCode.has(unicode)) {
            unicodeToCode.set(unicode, { codeHex, codeNum, byteLen });
          }
        }
      } else if (m[4]) {
        const arr = [...m[4].matchAll(/<([0-9A-Fa-f]+)>/g)].map(x => hexToUnicode(x[1]));
        for (let offset = 0; offset < arr.length && offset <= maxSpan; offset++) {
          const codeNum = startCode + offset;
          const codeHex = codeNum.toString(16).toUpperCase().padStart(byteLen * 2, '0');
          const unicode = arr[offset];
          codeToUnicode.set(codeHex, unicode);
          if (unicode && !unicodeToCode.has(unicode)) {
            unicodeToCode.set(unicode, { codeHex, codeNum, byteLen });
          }
        }
      }
    }
  }

  return {
    codeToUnicode,
    unicodeToCode,
    isTwoByte: codeByteLengths.has(2)
  };
}

// Standard WinAnsi overrides for 0x80..0x9F
const WIN_ANSI_EXT = new Map([
  [0x80, '\u20AC'], [0x82, '\u201A'], [0x83, '\u0192'], [0x84, '\u201E'],
  [0x85, '\u2026'], [0x86, '\u2020'], [0x87, '\u2021'], [0x88, '\u02C6'],
  [0x89, '\u2030'], [0x8A, '\u0160'], [0x8B, '\u2039'], [0x8C, '\u0152'],
  [0x8E, '\u017D'], [0x91, '\u2018'], [0x92, '\u2019'], [0x93, '\u201C'],
  [0x94, '\u201D'], [0x95, '\u2022'], [0x96, '\u2013'], [0x97, '\u2014'],
  [0x98, '\u02DC'], [0x99, '\u2122'], [0x9A, '\u0161'], [0x9B, '\u203A'],
  [0x9C, '\u0153'], [0x9E, '\u017E'], [0x9F, '\u0178']
]);

export const WIN_ANSI_REVERSE = new Map();
for (let c = 0x20; c <= 0x7e; c++) WIN_ANSI_REVERSE.set(String.fromCharCode(c), c);
for (let c = 0xa0; c <= 0xff; c++) WIN_ANSI_REVERSE.set(String.fromCharCode(c), c);
for (const [byte, ch] of WIN_ANSI_EXT.entries()) WIN_ANSI_REVERSE.set(ch, byte);

export function decodeWinAnsiByte(byte) {
  if (WIN_ANSI_EXT.has(byte)) return WIN_ANSI_EXT.get(byte);
  return String.fromCharCode(byte);
}

// Common glyph names used inside PDF /Encoding /Differences arrays
const GLYPH_NAME_TO_CHAR = new Map([
  ['space', ' '], ['exclam', '!'], ['quotedbl', '"'], ['numbersign', '#'],
  ['dollar', '$'], ['percent', '%'], ['ampersand', '&'], ['quotesingle', "'"],
  ['parenleft', '('], ['parenright', ')'], ['asterisk', '*'], ['plus', '+'],
  ['comma', ','], ['hyphen', '-'], ['minus', '-'], ['period', '.'],
  ['slash', '/'], ['colon', ':'], ['semicolon', ';'], ['less', '<'],
  ['equal', '='], ['greater', '>'], ['question', '?'], ['at', '@'],
  ['bracketleft', '['], ['backslash', '\\'], ['bracketright', ']'],
  ['underscore', '_'], ['quoteleft', '\u2018'], ['quoteright', '\u2019'],
  ['quotedblleft', '\u201C'], ['quotedblright', '\u201D'], ['bullet', '\u2022'],
  ['endash', '\u2013'], ['emdash', '\u2014'], ['ellipsis', '\u2026'],
  ['fi', 'fi'], ['fl', 'fl'], ['ff', 'ff'], ['ffi', 'ffi'], ['ffl', 'ffl']
]);

export function glyphNameToUnicode(name) {
  if (!name) return '';
  if (GLYPH_NAME_TO_CHAR.has(name)) return GLYPH_NAME_TO_CHAR.get(name);
  if (name.length === 1) return name;
  const uniMatch = /^uni([0-9A-Fa-f]{4})$/.exec(name);
  if (uniMatch) return String.fromCharCode(parseInt(uniMatch[1], 16));
  const uMatch = /^u([0-9A-Fa-f]{4,6})$/.exec(name);
  if (uMatch) return String.fromCodePoint(parseInt(uMatch[1], 16));
  return '';
}
