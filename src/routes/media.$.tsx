import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { createFileRoute } from "@tanstack/react-router";

/** Serves locally stored uploads (posters, page-builder images and videos) from STORAGE_DIR. */
export const Route = createFileRoute("/media/$")({
  server: {
    handlers: {
      GET: async ({ params, request }) => {
        const { readUpload } = await import("@/server/media.server");
        const file = await readUpload(params["_splat"] ?? "");
        if (!file) return new Response("Not found", { status: 404 });

        const headers: Record<string, string> = {
          "content-type": file.type,
          "cache-control": "public, max-age=3600",
          "x-content-type-options": "nosniff",
          "accept-ranges": "bytes",
        };
        // Range requests: browsers need them to seek and start playing video quickly.
        const m = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") ?? "");
        let start = 0;
        let end = file.size - 1;
        let status = 200;
        if (m && (m[1] || m[2])) {
          if (m[1]) {
            start = Number(m[1]);
            if (m[2]) end = Math.min(Number(m[2]), end);
          } else {
            start = Math.max(0, file.size - Number(m[2]));
          }
          if (start > end || start >= file.size) {
            return new Response(null, { status: 416, headers: { "content-range": `bytes */${file.size}` } });
          }
          status = 206;
          headers["content-range"] = `bytes ${start}-${end}/${file.size}`;
        }
        headers["content-length"] = String(end - start + 1);
        const body = Readable.toWeb(createReadStream(file.path, { start, end })) as unknown as ReadableStream;
        return new Response(body, { status, headers });
      },
    },
  },
});
