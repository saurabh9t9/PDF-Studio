export function fitTextareaToContent(textarea, minimumHeight = 0) {
  if (!textarea) return minimumHeight;
  textarea.style.height = 'auto';
  const measured = Number.isFinite(textarea.scrollHeight) ? textarea.scrollHeight : 0;
  const nextHeight = Math.max(minimumHeight || 0, measured);
  textarea.style.height = `${nextHeight}px`;
  return nextHeight;
}
