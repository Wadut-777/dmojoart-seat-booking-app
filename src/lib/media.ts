/** Browser-safe helpers for locally stored images (served by /media/* and uploaded via /api/upload). */

export function mediaUrl(path?: string | null): string | null {
  if (!path) return null;
  if (/^https?:\/\//i.test(path)) return path;
  // Already a site-relative URL (e.g. event posters come back as "/media/posters/…"): use as is.
  if (path.startsWith("/")) return path;
  return `/media/${path.replace(/\\/g, "/").split("/").map(encodeURIComponent).join("/")}`;
}

const MAX_DIMENSION = 2400;

/**
 * Shrinks a photo in the browser before upload (max 2400px, quality 0.82; PNG/WebP keep transparency).
 * GIFs, AVIFs, tiny files and anything the browser cannot decode are sent unchanged. Never throws.
 */
export async function compressImage(file: File): Promise<File> {
  try {
    if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 150 * 1024) return file;
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_DIMENSION / Math.max(bitmap.width, bitmap.height));
    const w = Math.round(bitmap.width * scale);
    const h = Math.round(bitmap.height * scale);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close?.();
    // JPEGs stay JPEG; PNG/WebP become WebP (keeps transparency, much smaller than PNG).
    const outType = file.type === "image/jpeg" ? "image/jpeg" : "image/webp";
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, outType, 0.82));
    if (!blob || blob.type !== outType || blob.size >= file.size) return file;
    const ext = outType === "image/jpeg" ? ".jpg" : ".webp";
    const name = file.name.replace(/\.[^.]+$/, "") + ext;
    return new File([blob], name, { type: outType });
  } catch {
    return file;
  }
}

export async function uploadMedia(file: File, folder: "posters" | "blocks"): Promise<string> {
  const body = new FormData();
  body.append("folder", folder);
  body.append("file", await compressImage(file));
  const res = await fetch("/api/upload", { method: "POST", body, credentials: "same-origin" });
  const json = (await res.json().catch(() => null)) as { path?: string; error?: string } | null;
  if (!res.ok || !json?.path) throw new Error(json?.error ?? "Upload failed.");
  return json.path;
}
