export function computeMagneticSnap(bounds, others = [], pageWidth = 0, pageHeight = 0, threshold = 6) {
  if (!bounds) {
    return { x: 0, y: 0, snapLines: [], spacingGuides: [] };
  }

  const xAnchors = [0, pageWidth / 2, pageWidth];
  const yAnchors = [0, pageHeight / 2, pageHeight];

  const xLines = xAnchors.map(position => ({ position, start: 0, end: pageHeight }));
  const yLines = yAnchors.map(position => ({ position, start: 0, end: pageWidth }));

  for (const other of others) {
    if (!other) continue;
    const oLeft = other.x;
    const oCenter = other.x + other.width / 2;
    const oRight = other.x + other.width;
    const oTop = other.y;
    const oMiddle = other.y + other.height / 2;
    const oBottom = other.y + other.height;

    const spanStartY = Math.min(bounds.y, oTop);
    const spanEndY = Math.max(bounds.y + bounds.height, oBottom);
    xLines.push(
      { position: oLeft, start: spanStartY, end: spanEndY },
      { position: oCenter, start: spanStartY, end: spanEndY },
      { position: oRight, start: spanStartY, end: spanEndY }
    );

    const spanStartX = Math.min(bounds.x, oLeft);
    const spanEndX = Math.max(bounds.x + bounds.width, oRight);
    yLines.push(
      { position: oTop, start: spanStartX, end: spanEndX },
      { position: oMiddle, start: spanStartX, end: spanEndX },
      { position: oBottom, start: spanStartX, end: spanEndX }
    );
  }

  const selfXOffsets = [0, bounds.width / 2, bounds.width];
  const selfYOffsets = [0, bounds.height / 2, bounds.height];

  let bestX = null;
  for (const offset of selfXOffsets) {
    const value = bounds.x + offset;
    for (const target of xLines) {
      const delta = target.position - value;
      const absDelta = Math.abs(delta);
      if (absDelta <= threshold && (!bestX || absDelta < bestX.absDelta)) {
        bestX = { absDelta, delta, position: target.position, start: target.start, end: target.end };
      }
    }
  }

  let bestY = null;
  for (const offset of selfYOffsets) {
    const value = bounds.y + offset;
    for (const target of yLines) {
      const delta = target.position - value;
      const absDelta = Math.abs(delta);
      if (absDelta <= threshold && (!bestY || absDelta < bestY.absDelta)) {
        bestY = { absDelta, delta, position: target.position, start: target.start, end: target.end };
      }
    }
  }

  const snapLines = [];
  let snappedX = bounds.x;
  let snappedY = bounds.y;

  if (bestX) {
    snappedX = bounds.x + bestX.delta;
    snapLines.push({
      axis: 'x',
      position: bestX.position,
      start: bestX.start,
      end: bestX.end
    });
  }

  if (bestY) {
    snappedY = bounds.y + bestY.delta;
    snapLines.push({
      axis: 'y',
      position: bestY.position,
      start: bestY.start,
      end: bestY.end
    });
  }

  return {
    x: snappedX,
    y: snappedY,
    snapLines,
    spacingGuides: []
  };
}
