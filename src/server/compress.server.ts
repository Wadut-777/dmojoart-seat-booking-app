import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Optional server-side compression of uploads. Every step is best-effort: if `sharp` or `ffmpeg` is not
 * installed, or anything fails, the original file is stored unchanged and the upload still succeeds.
 *
 *   images : `sharp` (optional: `npm i sharp`) – resize to max 2400px, re-encode, strip metadata
 *   video  : `ffmpeg` (apt install ffmpeg)     – H.264 MP4, max 1080p, CRF 28, faststart, no audio-bloat
 */

type SharpFn = (input: Buffer, opts?: object) => {
  rotate(): ReturnType<SharpFn>;
  resize(o: object): ReturnType<SharpFn>;
  jpeg(o: object): ReturnType<SharpFn>;
  png(o: object): ReturnType<SharpFn>;
  webp(o: object): ReturnType<SharpFn>;
  toBuffer(): Promise<Buffer>;
};

let sharpLoaded: SharpFn | null | undefined;
async function loadSharp(): Promise<SharpFn | null> {
  if (sharpLoaded !== undefined) return sharpLoaded;
  try {
    const name = "sharp"; // variable specifier so the bundler never tries to resolve it
    const mod = (await import(/* @vite-ignore */ name)) as { default?: SharpFn };
    sharpLoaded = mod.default ?? (mod as unknown as SharpFn);
  } catch {
    sharpLoaded = null;
    console.log("[compress] sharp is not installed; images are only compressed in the browser.");
  }
  return sharpLoaded;
}

/** Returns the smaller of the original and the re-encoded image (same format). */
export async function compressImage(buf: Buffer, ext: string): Promise<Buffer> {
  if (ext === ".gif" || ext === ".avif") return buf;
  const sharp = await loadSharp();
  if (!sharp) return buf;
  try {
    let img = sharp(buf).rotate().resize({ width: 2400, height: 2400, fit: "inside", withoutEnlargement: true });
    if (ext === ".png") img = img.png({ compressionLevel: 9, palette: true });
    else if (ext === ".webp") img = img.webp({ quality: 82 });
    else img = img.jpeg({ quality: 82, mozjpeg: true });
    const out = await img.toBuffer();
    return out.length < buf.length ? out : buf;
  } catch (e) {
    console.warn("[compress] image skipped:", e instanceof Error ? e.message : e);
    return buf;
  }
}

let ffmpegOk: boolean | undefined;
function run(cmd: string, args: string[], timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok: boolean) => {
      if (!done) {
        done = true;
        resolve(ok);
      }
    };
    try {
      const p = spawn(cmd, args, { stdio: "ignore" });
      const timer = setTimeout(() => {
        p.kill("SIGKILL");
        finish(false);
      }, timeoutMs);
      p.on("error", () => finish(false));
      p.on("close", (code) => {
        clearTimeout(timer);
        finish(code === 0);
      });
    } catch {
      finish(false);
    }
  });
}

/** Transcodes to a web-friendly MP4. Returns null when ffmpeg is missing/fails, or the result is not smaller. */
export async function compressVideo(buf: Buffer, ext: string): Promise<Buffer | null> {
  const bin = process.env["FFMPEG_PATH"] || "ffmpeg";
  if (ffmpegOk === undefined) ffmpegOk = await run(bin, ["-version"], 5000);
  if (!ffmpegOk) {
    console.log("[compress] ffmpeg not found; video stored as uploaded (apt install ffmpeg to enable compression).");
    return null;
  }
  const dir = await mkdtemp(join(tmpdir(), "dmojo-vid-"));
  try {
    const input = join(dir, `in${ext}`);
    const output = join(dir, "out.mp4");
    await writeFile(input, buf);
    const ok = await run(
      bin,
      [
        "-y", "-i", input,
        "-vf", "scale='min(1920,iw)':-2",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "96k",
        "-movflags", "+faststart",
        output,
      ],
      10 * 60 * 1000,
    );
    if (!ok) return null;
    const out = await readFile(output);
    return out.length > 0 && out.length < buf.length ? out : null;
  } catch (e) {
    console.warn("[compress] video skipped:", e instanceof Error ? e.message : e);
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
