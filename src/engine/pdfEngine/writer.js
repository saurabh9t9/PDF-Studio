import { PDFName } from 'pdf-lib';
import { serializeOperators } from './contentStreamCodec.js';

/**
 * Serializes modified PDF content streams back into valid Flate-compressed PDFs
 * while preserving unrelated objects, images, annotations, links, and metadata.
 */
export class PDFWriter {
  applyOperatorsToPage(pdfDoc, pageIndex, operators) {
    const page = pdfDoc.getPage(pageIndex);
    const bytes = serializeOperators(operators);
    const stream = pdfDoc.context.flateStream(bytes);
    const ref = pdfDoc.context.register(stream);
    page.node.set(PDFName.of('Contents'), ref);
    return bytes;
  }

  async save(pdfDoc, { useObjectStreams = true } = {}) {
    const saved = await pdfDoc.save({ useObjectStreams });
    return new Uint8Array(saved);
  }
}
