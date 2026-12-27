import { getCachedPdfDocument, invalidatePdfDocument } from '../../editor/pdfCache.js';

export class PDFRenderer {
  async loadDocument(source) {
    return getCachedPdfDocument(source);
  }

  async invalidate(sourceId) {
    return invalidatePdfDocument(sourceId);
  }

  async renderPage(source, pageIndex, canvas, { scale = 1, rotation = 0, renderScale = 1 } = {}) {
    const pdf = await this.loadDocument(source);
    const pdfPage = await pdf.getPage(pageIndex + 1);
    const effectiveRotation = ((pdfPage.rotate || 0) + rotation) % 360;
    const viewport = pdfPage.getViewport({ scale, rotation: effectiveRotation });

    canvas.width = Math.ceil(viewport.width * renderScale);
    canvas.height = Math.ceil(viewport.height * renderScale);
    canvas.style.width = `${viewport.width}px`;
    canvas.style.height = `${viewport.height}px`;

    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await pdfPage.render({
      canvasContext: ctx,
      viewport,
      transform: [renderScale, 0, 0, renderScale, 0, 0]
    }).promise;

    return { pdfPage, viewport, effectiveRotation };
  }

  async getTextContent(source, pageIndex) {
    const pdf = await this.loadDocument(source);
    const pdfPage = await pdf.getPage(pageIndex + 1);
    return { pdfPage, textContent: await pdfPage.getTextContent() };
  }
}
