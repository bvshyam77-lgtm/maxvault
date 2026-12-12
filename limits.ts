/** Device soft cap so IndexedDB stays comfortable in a browser tab. */
export const LOCAL_QUOTA = 500 * 1024 * 1024;

/** Above this, the tab would hold too large a base64/binary copy. */
export const LOCAL_FILE_MAX = 80 * 1024 * 1024;

/**
 * GitHub Git Data API accepts base64 JSON. Past ~20 MB the browser payload
 * becomes unreliable, especially on mobile. Larger files stay on-device.
 */
export const GITHUB_SYNC_MAX = 20 * 1024 * 1024;

/** GitHub rejects blobs at or above 100 MB. */
export const GITHUB_HARD_MAX = 100 * 1024 * 1024;

/** GitHub's own guidance: review files over 50 MB. */
export const GITHUB_WARN = 50 * 1024 * 1024;

/** Recommended repository size. GitHub slows down well before hard failure. */
export const GITHUB_REPO_SOFT = 1024 * 1024 * 1024;

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "0 B";
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = n / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const digits = value >= 10 || index === 0 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[index]}`;
}

export function rejectReason(size: number): string | null {
  if (size >= GITHUB_HARD_MAX) {
    return "GitHub blocks any file at or above 100 MB. It was not added.";
  }
  if (size > LOCAL_FILE_MAX) {
    return `This device keeps files up to ${formatBytes(LOCAL_FILE_MAX)} so the browser stays responsive. GitHub's hard cap is ${formatBytes(GITHUB_HARD_MAX)}.`;
  }
  return null;
}

export function localOnlyReason(size: number): string | null {
  if (size > GITHUB_SYNC_MAX) {
    return `Over ${formatBytes(GITHUB_SYNC_MAX)} — kept on this device. Browser uploads through the GitHub Git Data API are capped there; GitHub itself rejects files at 100 MB.`;
  }
  return null;
}

export type FileCategory = "Images" | "Video" | "Audio" | "Documents" | "Other";

export function categoryOf(mime: string, name: string): FileCategory {
  if (mime.startsWith("image/")) return "Images";
  if (mime.startsWith("video/")) return "Video";
  if (mime.startsWith("audio/")) return "Audio";
  if (
    mime.startsWith("text/") ||
    mime.includes("pdf") ||
    mime.includes("json") ||
    mime.includes("javascript") ||
    /\.(md|txt|csv|json|ts|tsx|js|css|html)$/i.test(name)
  ) {
    return "Documents";
  }
  return "Other";
}
