import { isPointInLayer } from './coordinates.js';

export function areTextLinesCompatible(line, candidate) {
  if (!line || !candidate) return false;
  const lineSize = line.fontSize || line.height || 12;
  const candidateSize = candidate.fontSize || candidate.height || 12;
  const sizeRatio = Math.max(lineSize, candidateSize) / Math.max(1, Math.min(lineSize, candidateSize));
  if (sizeRatio > 1.35) return false;
  if (line.font && candidate.font && line.font !== candidate.font) return false;

  const lineLeft = line.x;
  const lineRight = line.x + (line.width || 0);
  const lineCenter = (lineLeft + lineRight) / 2;
  const candidateLeft = candidate.x;
  const candidateRight = candidate.x + (candidate.width || 0);
  const candidateCenter = (candidateLeft + candidateRight) / 2;

  const overlap = Math.min(lineRight, candidateRight) - Math.max(lineLeft, candidateLeft);
  const alignTolerance = Math.max(6, Math.max(lineSize, candidateSize) * 1.25);

  const aligned =
    Math.abs(lineLeft - candidateLeft) <= alignTolerance ||
    Math.abs(lineRight - candidateRight) <= alignTolerance ||
    Math.abs(lineCenter - candidateCenter) <= alignTolerance;

  return overlap > 0 || aligned;
}

export function findTextBlockAt(blocks, point, padding = 2) {
  if (!Array.isArray(blocks) || !point) return null;
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index];
    if (isPointInLayer(point.x, point.y, block, padding)) {
      return block;
    }
  }
  return null;
}
