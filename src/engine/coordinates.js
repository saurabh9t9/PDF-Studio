export function screenToPageCoords(clientX, clientY, stageRect, pan = { x: 0, y: 0 }, zoom = 1) {
  const safeZoom = zoom || 1;
  const originX = stageRect?.left || 0;
  const originY = stageRect?.top || 0;
  const panX = pan?.x || 0;
  const panY = pan?.y || 0;
  return {
    x: (clientX - originX - panX) / safeZoom,
    y: (clientY - originY - panY) / safeZoom
  };
}

export function isPointInLayer(px, py, layer, padding = 0) {
  if (!layer) return false;
  const width = layer.width || 0;
  const height = layer.height || 0;
  const halfWidth = width / 2;
  const halfHeight = height / 2;
  const centerX = layer.x + halfWidth;
  const centerY = layer.y + halfHeight;
  const angle = -((layer.rotation || 0) * Math.PI) / 180;
  const dx = px - centerX;
  const dy = py - centerY;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const localX = dx * cos - dy * sin;
  const localY = dx * sin + dy * cos;
  return (
    Math.abs(localX) <= halfWidth + padding &&
    Math.abs(localY) <= halfHeight + padding
  );
}
