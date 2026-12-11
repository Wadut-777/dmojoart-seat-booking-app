import { mkdir, stat, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";

/** Uploaded images (event posters, page-builder blocks) live on local disk. */
let announced = false;

export function storageRoot(): string {
  // Tolerate quotes, stray spaces and "~" in .env (e.g. STORAGE_DIR="D:\\dmojo\\media" or ~/dmojo/media).
  let raw = (process.env["STORAGE_DIR"] ?? "").trim().replace(/^(['"])(.*)\1$/, "$2").trim();
  if (raw.startsWith("~")) raw = join(process.env["HOME"] ?? process.env["USERPROFILE"] ?? "", raw.slice(1));
  const root = resolve(raw || "./storage/event-media");
  if (!announced) {
    announced = true;
    console.log(`[media] storing and serving uploads from ${root}${raw ? "" : " (STORAGE_DIR is not set; using the default)"}`);
  }
  return root;
}

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 150 * 1024 * 1024;
export const UPLOAD_FOLDERS = ["posters", "blocks"] as const;

const TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
};

export function contentTypeFor(path: string): string | null {
  return TYPES[extname(path).toLowerCase()] ?? null;
}

/** Resolves a stored relative path to a file inside the storage root, or null if it escapes it. */
function safePath(relative: string): string | null {
  const root = storageRoot();
  const full = resolve(root, normalize(relative));
  return full === root || full.startsWith(root + sep) ? full : null;
}

export async function saveUpload(folder: (typeof UPLOAD_FOLDERS)[number], file: File): Promise<string> {
  let ext = extname(file.name).toLowerCase();
  const type = TYPES[ext];
  const isVideo = !!type?.startsWith("video/") && file.type.startsWith("video/");
  const isImage = !!type?.startsWith("image/") && file.type.startsWith("image/");
  if (!isImage && !isVideo) throw new Error("Allowed: JPG, PNG, WebP, GIF, AVIF images or MP4, WebM, MOV videos.");
  if (isVideo && folder !== "blocks") throw new Error("Videos can only be uploaded for page sections.");
  if (file.size > (isVideo ? MAX_VIDEO_BYTES : MAX_UPLOAD_BYTES)) {
    throw new Error(isVideo ? "Video is larger than 150 MB." : "Image is larger than 10 MB.");
  }
  let data: Buffer = Buffer.from(await file.arrayBuffer());
  const base = file.name.slice(0, -ext.length).replace(/[^\w-]+/g, "_").slice(0, 60) || (isVideo ? "video" : "image");

  const compress = await import("./compress.server");
  if (isVideo) {
    const out = await compress.compressVideo(data, ext);
    if (out) {
      data = out;
      ext = ".mp4";
    }
  } else {
    data = await compress.compressImage(data, ext);
  }

  const relative = `${folder}/${randomUUID()}-${base}${ext}`;
  const full = safePath(relative);
  if (!full) throw new Error("Invalid file name.");
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, data);
  return relative;
}

/** Resolves a stored upload for serving (the route streams it, with Range support for video). */
export async function readUpload(relative: string): Promise<{ path: string; size: number; type: string } | null> {
  const type = contentTypeFor(relative);
  const full = safePath(join(relative));
  if (!type || !full) return null;
  try {
    const st = await stat(full);
    if (!st.isFile()) return null;
    return { path: full, size: st.size, type };
  } catch {
    console.warn(`[media] file not found: ${full} (STORAGE_DIR resolves to ${storageRoot()})`);
    return null;
  }
}
