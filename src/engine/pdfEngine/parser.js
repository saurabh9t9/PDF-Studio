import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib';
import {
  IDENTITY_MATRIX,
  applyMatrix,
  decodeWinAnsiByte,
  glyphNameToUnicode,
  multiplyMatrix,
  parseContentOperators,
  parseToUnicodeCMap,
  readStreamBytes
} from './contentStreamCodec.js';

function lookupDict(doc, value) {
  if (!value) return null;
  const resolved = doc.context.lookup(value);
  return resolved instanceof PDFDict ? resolved : null;
}

function lookupStream(doc, value) {
  if (!value) return null;
  const resolved = doc.context.lookup(value);
  return resolved instanceof PDFRawStream ? resolved : null;
}

function lookupArray(doc, value) {
  if (!value) return null;
  const resolved = doc.context.lookup(value);
  return resolved instanceof PDFArray ? resolved : null;
}

function nameStr(val) {
  if (!val) return '';
  return val.decodeText ? val.decodeText() : String(val).replace(/^\//, '');
}

function numVal(val, fallback = 0) {
  if (val instanceof PDFNumber) return val.asNumber();
  if (typeof val === 'number') return val;
  return fallback;
}

export class PDFParser {
  /**
   * Inspects document-level signatures, encryption status, and AcroForm flags.
   */
  inspectDocumentMeta(pdfDoc) {
    const catalog = pdfDoc.catalog;
    const acroForm = lookupDict(pdfDoc, catalog.get(PDFName.of('AcroForm')));
    const sigFlags = acroForm ? numVal(acroForm.get(PDFName.of('SigFlags')), 0) : 0;
    const hasSignatures = Boolean((sigFlags & 1) !== 0) || this._catalogHasSigField(pdfDoc, acroForm);
    const isEncrypted = Boolean(pdfDoc.isEncrypted);
    return {
      pageCount: pdfDoc.getPageCount(),
      hasSignatures,
      sigFlags,
      isEncrypted
    };
  }

  _catalogHasSigField(pdfDoc, acroForm) {
    if (!acroForm) return false;
    const fields = lookupArray(pdfDoc, acroForm.get(PDFName.of('Fields')));
    if (!fields) return false;
    for (let i = 0; i < fields.size(); i++) {
      const field = lookupDict(pdfDoc, fields.get(i));
      if (!field) continue;
      const ft = field.get(PDFName.of('FT'));
      if (ft && nameStr(ft) === 'Sig') return true;
      const v = lookupDict(pdfDoc, field.get(PDFName.of('V')));
      if (v && v.get(PDFName.of('ByteRange'))) return true;
    }
    return false;
  }

  /**
   * Extracts font resource metadata including encoding, /Differences, /ToUnicode CMap, and embedded FontFile bytes.
   */
  inspectPageFonts(pdfDoc, page) {
    const fonts = new Map();
    const resources = lookupDict(pdfDoc, page.node.get(PDFName.of('Resources')));
    const fontDict = resources ? lookupDict(pdfDoc, resources.get(PDFName.of('Font'))) : null;
    if (!fontDict) return fonts;

    for (const [key, ref] of fontDict.entries()) {
      const resName = nameStr(key);
      const fd = lookupDict(pdfDoc, ref);
      if (!fd) continue;

      const subtype = nameStr(fd.get(PDFName.of('Subtype')));
      const baseFont = nameStr(fd.get(PDFName.of('BaseFont')));
      const isSubset = /^[A-Z]{6}\+/.test(baseFont);
      const cleanBaseFont = isSubset ? baseFont.slice(7) : baseFont;
      const isComposite = subtype === 'Type0';

      // /ToUnicode CMap
      const toUnicodeStream = lookupStream(pdfDoc, fd.get(PDFName.of('ToUnicode')));
      const toUnicode = toUnicodeStream ? parseToUnicodeCMap(readStreamBytes(toUnicodeStream)) : null;

      // /Encoding + /Differences
      const encodingObj = fd.get(PDFName.of('Encoding'));
      let encodingName = '';
      const codeToUnicode = new Map();
      const unicodeToCode = new Map();
      if (encodingObj) {
        const resolvedEnc = pdfDoc.context.lookup(encodingObj);
        if (resolvedEnc instanceof PDFName) {
          encodingName = nameStr(resolvedEnc);
        } else if (resolvedEnc instanceof PDFDict) {
          encodingName = nameStr(resolvedEnc.get(PDFName.of('BaseEncoding')));
          const diffs = lookupArray(pdfDoc, resolvedEnc.get(PDFName.of('Differences')));
          if (diffs) {
            let code = 0;
            for (let i = 0; i < diffs.size(); i++) {
              const entry = pdfDoc.context.lookup(diffs.get(i));
              if (entry instanceof PDFNumber) {
                code = entry.asNumber();
              } else if (entry instanceof PDFName) {
                const gName = nameStr(entry);
                const ch = glyphNameToUnicode(gName);
                if (ch) {
                  codeToUnicode.set(code, ch);
                  if (!unicodeToCode.has(ch)) unicodeToCode.set(ch, code);
                }
                code++;
              }
            }
          }
        }
      }

      // Embedded font stream & descriptor (handles both simple and Type0/CIDFontType2 descendants)
      let descriptor = lookupDict(pdfDoc, fd.get(PDFName.of('FontDescriptor')));
      let widths = null;
      let firstChar = 0;
      let missingWidth = 0;
      let cidDefaultWidth = 1000;

      if (isComposite) {
        const descendants = lookupArray(pdfDoc, fd.get(PDFName.of('DescendantFonts')));
        const cidFont = descendants && descendants.size() > 0 ? lookupDict(pdfDoc, descendants.get(0)) : null;
        if (cidFont) {
          descriptor = lookupDict(pdfDoc, cidFont.get(PDFName.of('FontDescriptor'))) || descriptor;
          cidDefaultWidth = numVal(cidFont.get(PDFName.of('DW')), 1000);
          const wArr = lookupArray(pdfDoc, cidFont.get(PDFName.of('W')));
          if (wArr) widths = this._parseCidWidths(pdfDoc, wArr);
        }
      } else {
        firstChar = numVal(fd.get(PDFName.of('FirstChar')), 0);
        const wArr = lookupArray(pdfDoc, fd.get(PDFName.of('Widths')));
        if (wArr) {
          widths = new Map();
          for (let i = 0; i < wArr.size(); i++) {
            const val = pdfDoc.context.lookup(wArr.get(i));
            widths.set(firstChar + i, numVal(val, 500));
          }
        }
      }

      let fontFileBytes = null;
      let fontFileType = null;
      let ascent = 800;
      let descent = -200;
      if (descriptor) {
        ascent = numVal(descriptor.get(PDFName.of('Ascent')), 800);
        descent = numVal(descriptor.get(PDFName.of('Descent')), -200);
        missingWidth = numVal(descriptor.get(PDFName.of('MissingWidth')), 0);
        for (const [k, kind] of [['FontFile2', 'truetype'], ['FontFile3', 'opentype'], ['FontFile', 'type1']]) {
          const stream = lookupStream(pdfDoc, descriptor.get(PDFName.of(k)));
          if (stream) {
            fontFileBytes = readStreamBytes(stream);
            fontFileType = kind;
            break;
          }
        }
      }

      fonts.set(resName, {
        resourceName: resName,
        ref,
        dict: fd,
        subtype,
        baseFont,
        cleanBaseFont,
        isSubset,
        isComposite,
        encodingName,
        toUnicode,
        diffCodeToUnicode: codeToUnicode,
        diffUnicodeToCode: unicodeToCode,
        widths,
        firstChar,
        missingWidth,
        cidDefaultWidth,
        ascent,
        descent,
        fontFileBytes,
        fontFileType
      });
    }
    return fonts;
  }

  _parseCidWidths(pdfDoc, wArr) {
    const map = new Map();
    let i = 0;
    while (i < wArr.size()) {
      const first = numVal(pdfDoc.context.lookup(wArr.get(i)), 0);
      const second = pdfDoc.context.lookup(wArr.get(i + 1));
      if (second instanceof PDFArray) {
        for (let k = 0; k < second.size(); k++) {
          map.set(first + k, numVal(pdfDoc.context.lookup(second.get(k)), 1000));
        }
        i += 2;
      } else {
        const last = numVal(second, first);
        const w = numVal(pdfDoc.context.lookup(wArr.get(i + 2)), 1000);
        for (let cid = first; cid <= last && cid - first < 8192; cid++) {
          map.set(cid, w);
        }
        i += 3;
      }
    }
    return map;
  }

  /**
   * Reads concatenated raw content stream bytes for a PDF page.
   */
  readPageContentBytes(pdfDoc, page) {
    const contents = page.node.get(PDFName.of('Contents'));
    if (!contents) return new Uint8Array(0);
    const resolved = pdfDoc.context.lookup(contents);
    if (resolved instanceof PDFRawStream) {
      return readStreamBytes(resolved);
    }
    if (resolved instanceof PDFArray) {
      const chunks = [];
      let total = 0;
      for (let i = 0; i < resolved.size(); i++) {
        const s = lookupStream(pdfDoc, resolved.get(i));
        if (!s) continue;
        const b = readStreamBytes(s);
        chunks.push(b);
        total += b.length + 1;
      }
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const c of chunks) {
        merged.set(c, offset);
        offset += c.length;
        merged[offset++] = 10; // newline separator between streams
      }
      return merged;
    }
    return new Uint8Array(0);
  }

  /**
   * Decodes raw PDF string bytes using a parsed font's /ToUnicode CMap, /Differences, or WinAnsi.
   */
  decodeStringBytes(bytes, fontInfo) {
    if (!bytes || !bytes.length) return '';
    if (fontInfo?.toUnicode && fontInfo.toUnicode.codeToUnicode.size > 0) {
      const twoByte = fontInfo.isComposite || fontInfo.toUnicode.isTwoByte;
      const step = twoByte ? 2 : 1;
      let out = '';
      for (let i = 0; i < bytes.length; i += step) {
        let hex = bytes[i].toString(16).toUpperCase().padStart(2, '0');
        if (step === 2 && i + 1 < bytes.length) {
          hex += bytes[i + 1].toString(16).toUpperCase().padStart(2, '0');
        }
        const mapped = fontInfo.toUnicode.codeToUnicode.get(hex);
        if (mapped !== undefined) {
          out += mapped;
        } else if (step === 1) {
          out += fontInfo.diffCodeToUnicode.get(bytes[i]) || decodeWinAnsiByte(bytes[i]);
        }
      }
      return out;
    }
    let out = '';
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      out += fontInfo?.diffCodeToUnicode?.get(b) || decodeWinAnsiByte(b);
    }
    return out;
  }

  /**
   * Full content-stream parse for one page: extracts all BT..ET blocks, text operators, images, and vector bounds.
   */
  parsePage(pdfDoc, pageIndex) {
    const page = pdfDoc.getPage(pageIndex);
    const { width: pageWidth, height: pageHeight } = page.getSize();
    const fonts = this.inspectPageFonts(pdfDoc, page);
    const contentBytes = this.readPageContentBytes(pdfDoc, page);
    const operators = parseContentOperators(contentBytes);

    const resources = lookupDict(pdfDoc, page.node.get(PDFName.of('Resources')));
    const xObjectDict = resources ? lookupDict(pdfDoc, resources.get(PDFName.of('XObject'))) : null;

    const textBlocks = [];
    const graphicsObjects = [];
    const warnings = [];
    let hasFormXObject = false;

    const gsStack = [];
    let gs = {
      ctm: [...IDENTITY_MATRIX],
      fillColor: '#000000',
      fillColorOp: { op: 'rg', args: [0, 0, 0] },
      fontName: null,
      fontSize: 12,
      charSpacing: 0,
      wordSpacing: 0,
      horizScale: 100,
      leading: 0,
      renderMode: 0,
      rise: 0
    };

    let inText = false;
    let currentBlock = null;
    let tm = [...IDENTITY_MATRIX];
    let tlm = [...IDENTITY_MATRIX];
    let pathPoints = [];

    const cloneGs = () => ({
      ...gs,
      ctm: [...gs.ctm],
      fillColorOp: { ...gs.fillColorOp, args: [...gs.fillColorOp.args] }
    });

    const colorToHex = (r, g, b) => {
      const ch = v => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
      return `#${ch(r)}${ch(g)}${ch(b)}`;
    };

    const numArg = (args, i, fallback = 0) => args[i]?.type === 'number' ? args[i].value : fallback;

    const measureAdvancePdfUnits = (bytes, fontInfo) => {
      if (!bytes?.length) return 0;
      let total = 0;
      const step = fontInfo?.isComposite || fontInfo?.toUnicode?.isTwoByte ? 2 : 1;
      for (let i = 0; i < bytes.length; i += step) {
        let code = bytes[i];
        if (step === 2 && i + 1 < bytes.length) code = (bytes[i] << 8) | bytes[i + 1];
        const w = fontInfo?.widths?.get(code);
        const unitW = w !== undefined ? w : (fontInfo?.isComposite ? fontInfo.cidDefaultWidth : (fontInfo?.missingWidth || 500));
        total += (unitW / 1000) * gs.fontSize + gs.charSpacing;
        if (step === 1 && code === 32) total += gs.wordSpacing;
      }
      return total * (gs.horizScale / 100);
    };

    const emitTextRun = (opEntry, rawItems) => {
      const fontInfo = fonts.get(gs.fontName) || null;
      const combinedMatrix = multiplyMatrix(gs.ctm, tm);
      const [originX, originY] = applyMatrix(combinedMatrix, 0, gs.rise);
      const effectiveSize = Math.max(1, Math.hypot(combinedMatrix[0], combinedMatrix[1]) * gs.fontSize);

      let text = '';
      let runAdvance = 0;
      for (const item of rawItems) {
        if (item.type === 'string' || item.type === 'hexstring') {
          text += this.decodeStringBytes(item.bytes, fontInfo);
          runAdvance += measureAdvancePdfUnits(item.bytes, fontInfo);
        } else if (item.type === 'number') {
          // TJ kerning adjustment in thousandths of em (negative = move right)
          const shift = (-item.value / 1000) * gs.fontSize * (gs.horizScale / 100);
          runAdvance += shift;
          if (item.value <= -160 && !/\s$/.test(text)) {
            text += ' ';
          }
        }
      }

      const scaleX = Math.hypot(combinedMatrix[0], combinedMatrix[1]) || 1;
      const worldWidth = runAdvance * scaleX;
      const angle = Math.atan2(combinedMatrix[1], combinedMatrix[0]) * 180 / Math.PI;

      // Advance text matrix in PDF user space (matches PDF spec)
      tm = multiplyMatrix(tm, [1, 0, 0, 1, runAdvance, 0]);

      if (!currentBlock) return;
      currentBlock.runs.push({
        opIndex: opEntry.index,
        op: opEntry.op,
        text,
        fontName: gs.fontName,
        fontInfo,
        fontSize: gs.fontSize,
        effectiveSize,
        charSpacing: gs.charSpacing,
        wordSpacing: gs.wordSpacing,
        horizScale: gs.horizScale,
        leading: gs.leading,
        renderMode: gs.renderMode,
        rise: gs.rise,
        fillColor: gs.fillColor,
        fillColorOp: { ...gs.fillColorOp, args: [...gs.fillColorOp.args] },
        tm: [...combinedMatrix],
        rawTm: [...tm],
        ctm: [...gs.ctm],
        x: originX,
        y: originY,
        width: Math.max(0, worldWidth),
        angle
      });
    };

    for (const entry of operators) {
      const { op, args, index } = entry;

      switch (op) {
        case 'q':
          gsStack.push(cloneGs());
          break;
        case 'Q':
          if (gsStack.length) gs = gsStack.pop();
          break;
        case 'cm':
          if (args.length >= 6) {
            gs.ctm = multiplyMatrix(gs.ctm, [
              numArg(args, 0, 1), numArg(args, 1), numArg(args, 2),
              numArg(args, 3, 1), numArg(args, 4), numArg(args, 5)
            ]);
          }
          break;
        case 'g':
          gs.fillColor = colorToHex(numArg(args, 0), numArg(args, 0), numArg(args, 0));
          gs.fillColorOp = { op: 'g', args: [numArg(args, 0)] };
          break;
        case 'rg':
          gs.fillColor = colorToHex(numArg(args, 0), numArg(args, 1), numArg(args, 2));
          gs.fillColorOp = { op: 'rg', args: [numArg(args, 0), numArg(args, 1), numArg(args, 2)] };
          break;
        case 'k': {
          const c = numArg(args, 0), m = numArg(args, 1), y = numArg(args, 2), k = numArg(args, 3);
          gs.fillColor = colorToHex((1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k));
          gs.fillColorOp = { op: 'k', args: [c, m, y, k] };
          break;
        }
        case 'BT':
          inText = true;
          tm = [...IDENTITY_MATRIX];
          tlm = [...IDENTITY_MATRIX];
          currentBlock = {
            id: `bt-${pageIndex}-${textBlocks.length}`,
            startOpIndex: index,
            endOpIndex: index,
            runs: []
          };
          break;
        case 'ET':
          if (currentBlock) {
            currentBlock.endOpIndex = index;
            if (currentBlock.runs.length) textBlocks.push(currentBlock);
            currentBlock = null;
          }
          inText = false;
          break;
        case 'Tf':
          if (args.length >= 2) {
            gs.fontName = args[0]?.type === 'name' ? args[0].value : gs.fontName;
            gs.fontSize = numArg(args, 1, gs.fontSize);
          }
          break;
        case 'Tc': gs.charSpacing = numArg(args, 0); break;
        case 'Tw': gs.wordSpacing = numArg(args, 0); break;
        case 'Tz': gs.horizScale = numArg(args, 0, 100); break;
        case 'TL': gs.leading = numArg(args, 0); break;
        case 'Tr': gs.renderMode = numArg(args, 0); break;
        case 'Ts': gs.rise = numArg(args, 0); break;
        case 'Tm':
          if (inText && args.length >= 6) {
            tm = [
              numArg(args, 0, 1), numArg(args, 1), numArg(args, 2),
              numArg(args, 3, 1), numArg(args, 4), numArg(args, 5)
            ];
            tlm = [...tm];
          }
          break;
        case 'Td':
          if (inText && args.length >= 2) {
            tlm = multiplyMatrix(tlm, [1, 0, 0, 1, numArg(args, 0), numArg(args, 1)]);
            tm = [...tlm];
          }
          break;
        case 'TD':
          if (inText && args.length >= 2) {
            const ty = numArg(args, 1);
            gs.leading = -ty;
            tlm = multiplyMatrix(tlm, [1, 0, 0, 1, numArg(args, 0), ty]);
            tm = [...tlm];
          }
          break;
        case 'T*':
          if (inText) {
            tlm = multiplyMatrix(tlm, [1, 0, 0, 1, 0, -gs.leading]);
            tm = [...tlm];
          }
          break;
        case 'Tj':
          if (inText && args[0]) emitTextRun(entry, [args[0]]);
          break;
        case 'TJ':
          if (inText && args[0]?.type === 'array') emitTextRun(entry, args[0].value);
          break;
        case "'":
          if (inText && args[0]) {
            tlm = multiplyMatrix(tlm, [1, 0, 0, 1, 0, -gs.leading]);
            tm = [...tlm];
            emitTextRun(entry, [args[0]]);
          }
          break;
        case '"':
          if (inText && args.length >= 3) {
            gs.wordSpacing = numArg(args, 0);
            gs.charSpacing = numArg(args, 1);
            tlm = multiplyMatrix(tlm, [1, 0, 0, 1, 0, -gs.leading]);
            tm = [...tlm];
            emitTextRun(entry, [args[2]]);
          }
          break;
        case 'm':
        case 'l':
          if (args.length >= 2) pathPoints.push(applyMatrix(gs.ctm, numArg(args, 0), numArg(args, 1)));
          break;
        case 're':
          if (args.length >= 4) {
            const rx = numArg(args, 0), ry = numArg(args, 1), rw = numArg(args, 2), rh = numArg(args, 3);
            pathPoints.push(applyMatrix(gs.ctm, rx, ry));
            pathPoints.push(applyMatrix(gs.ctm, rx + rw, ry + rh));
          }
          break;
        case 'f':
        case 'F':
        case 'f*':
        case 'S':
        case 's':
        case 'B':
        case 'B*':
        case 'b':
        case 'b*':
          if (pathPoints.length >= 2) {
            const xs = pathPoints.map(p => p[0]);
            const ys = pathPoints.map(p => p[1]);
            const minX = Math.min(...xs), maxX = Math.max(...xs);
            const minY = Math.min(...ys), maxY = Math.max(...ys);
            // Skip full-page white background fills from collision bounds
            const isPageBg = (maxX - minX) >= pageWidth * 0.9 && (maxY - minY) >= pageHeight * 0.9;
            if (!isPageBg && maxX - minX > 1 && maxY - minY > 1) {
              graphicsObjects.push({
                kind: 'vector',
                opIndex: index,
                pdfRect: { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
              });
            }
          }
          pathPoints = [];
          break;
        case 'n':
          pathPoints = [];
          break;
        case 'Do': {
          const xName = args[0]?.type === 'name' ? args[0].value : '';
          const xObj = xObjectDict && xName ? lookupStream(pdfDoc, xObjectDict.get(PDFName.of(xName))) : null;
          const xSubtype = xObj ? nameStr(xObj.dict.get(PDFName.of('Subtype'))) : '';
          if (xSubtype === 'Form') {
            hasFormXObject = true;
            warnings.push(`Form XObject "/${xName}" detected on page ${pageIndex + 1}; text inside nested Form XObjects is read-only unless flattened.`);
          } else {
            const p0 = applyMatrix(gs.ctm, 0, 0);
            const p1 = applyMatrix(gs.ctm, 1, 0);
            const p2 = applyMatrix(gs.ctm, 0, 1);
            const p3 = applyMatrix(gs.ctm, 1, 1);
            const xs = [p0[0], p1[0], p2[0], p3[0]];
            const ys = [p0[1], p1[1], p2[1], p3[1]];
            graphicsObjects.push({
              kind: 'image',
              name: xName,
              opIndex: index,
              pdfRect: {
                x: Math.min(...xs),
                y: Math.min(...ys),
                width: Math.max(...xs) - Math.min(...xs),
                height: Math.max(...ys) - Math.min(...ys)
              }
            });
          }
          break;
        }
        default:
          break;
      }
    }

    return {
      pageIndex,
      pageWidth,
      pageHeight,
      fonts,
      operators,
      textBlocks,
      graphicsObjects,
      hasFormXObject,
      warnings
    };
  }
}
