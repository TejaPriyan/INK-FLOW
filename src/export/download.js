/** Shared download, clipboard, and Web Share helpers for every exporter. */

/**
 * Save a Blob as a file. Uses a generous 60s revoke timeout so slow "Save As" dialogs
 * never fail mid-save. Returns a helper to re-trigger the download if Safari expired
 * transient user activation after a long async export.
 */
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const trigger = () => {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };
  trigger();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return { filename, size: blob.size, retry: () => downloadBlob(blob, filename) };
}

/** True when the browser supports sharing a File via the native Web Share sheet. */
export function canShareFile(blob, filename) {
  if (typeof navigator === 'undefined' || typeof navigator.canShare !== 'function' || typeof File === 'undefined') {
    return false;
  }
  try {
    return navigator.canShare({ files: [new File([blob], filename, { type: blob.type || 'application/octet-stream' })] });
  } catch (err) {
    return false;
  }
}

/** Open the native share sheet for a Blob (great on iOS/Android for saving to Photos). */
export async function shareBlob(blob, filename, title = 'InkFlow') {
  const file = new File([blob], filename, { type: blob.type || 'application/octet-stream' });
  await navigator.share({ files: [file], title });
}

/** Copy a PNG Blob directly to the system clipboard. */
export async function copyPngBlob(blob) {
  if (typeof navigator === 'undefined' || !navigator.clipboard || typeof navigator.clipboard.write !== 'function' || typeof ClipboardItem === 'undefined') {
    throw new Error('This browser cannot copy images to the clipboard.');
  }
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
}

/** "inkflow-sketch-portrait" style base name without extension or trailing hyphens. */
export function fileStem(modeId, imageName = 'image') {
  const clean = String(imageName || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return ['inkflow', modeId, clean || 'image'].filter(Boolean).join('-');
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 999.5) return `${Math.round(kb)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
