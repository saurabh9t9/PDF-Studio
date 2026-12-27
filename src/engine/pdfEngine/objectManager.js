function intersects(a, b, tolerance = 1.5) {
  return !(
    a.x + a.width <= b.x + tolerance ||
    b.x + b.width <= a.x + tolerance ||
    a.y + a.height <= b.y + tolerance ||
    b.y + b.height <= a.y + tolerance
  );
}

/**
 * Geometric object & collision manager checking text-to-text overlap,
 * text-to-image overlap, clipping, and page-boundary violations.
 */
export class ObjectManager {
  detectCollisions(pageModel, updatedRect = null, editedParagraphId = null) {
    const issues = [];
    const { pageWidth, pageHeight, paragraphs = [], graphicsObjects = [] } = pageModel;

    const boxes = paragraphs.map(p => ({
      id: p.id,
      rect: p.id === editedParagraphId && updatedRect ? updatedRect : p.pdfRect
    }));

    // 1. Out-of-bounds / clipping against page boundaries
    for (const box of boxes) {
      const r = box.rect;
      if (r.x < -1 || r.y < -1 || r.x + r.width > pageWidth + 1 || r.y + r.height > pageHeight + 1) {
        issues.push({
          type: 'page-clip',
          severity: 'warning',
          paragraphId: box.id,
          rect: r,
          message: 'Text extends beyond the page boundary and may be clipped.'
        });
      }
    }

    // 2. Text-to-text overlaps
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        if (editedParagraphId && boxes[i].id !== editedParagraphId && boxes[j].id !== editedParagraphId) continue;
        if (intersects(boxes[i].rect, boxes[j].rect, 2)) {
          issues.push({
            type: 'text-overlap',
            severity: 'error',
            paragraphId: boxes[i].id,
            otherId: boxes[j].id,
            rect: boxes[i].rect,
            message: 'Edited text overlaps another text block on the page.'
          });
        }
      }
    }

    // 3. Text-to-image collisions (skip vector background fills intentionally layered behind text)
    const imageObjs = graphicsObjects.filter(g => g.kind === 'image');
    for (const box of boxes) {
      if (editedParagraphId && box.id !== editedParagraphId) continue;
      for (const img of imageObjs) {
        if (intersects(box.rect, img.pdfRect, 3)) {
          issues.push({
            type: 'image-overlap',
            severity: 'warning',
            paragraphId: box.id,
            imageName: img.name,
            rect: img.pdfRect,
            message: `Edited text overlaps embedded image "${img.name || 'image'}".`
          });
        }
      }
    }

    return issues;
  }
}
