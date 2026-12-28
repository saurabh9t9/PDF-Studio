/**
 * Pure per-view Undo/Redo history stack.
 * Stores opaque snapshots cloned by the caller so each workspace view
 * (Organize, Edit, Pipeline) maintains completely isolated undo history.
 */
export function createHistoryStack({ maxDepth = 40 } = {}) {
  let past = [];
  let future = [];

  function push(snapshot, label = '') {
    past.push({ snapshot, label });
    if (past.length > maxDepth) {
      past.shift();
    }
    future = [];
  }

  function undo(currentSnapshot) {
    if (!past.length) return null;
    const entry = past.pop();
    future.push({ snapshot: currentSnapshot, label: entry.label });
    if (future.length > maxDepth) {
      future.shift();
    }
    return entry;
  }

  function redo(currentSnapshot) {
    if (!future.length) return null;
    const entry = future.pop();
    past.push({ snapshot: currentSnapshot, label: entry.label });
    if (past.length > maxDepth) {
      past.shift();
    }
    return entry;
  }

  return {
    push,
    undo,
    redo,
    canUndo: () => past.length > 0,
    canRedo: () => future.length > 0,
    peekUndoLabel: () => past[past.length - 1]?.label || '',
    peekRedoLabel: () => future[future.length - 1]?.label || '',
    counts: () => ({ past: past.length, future: future.length }),
    clear() {
      past = [];
      future = [];
    }
  };
}
