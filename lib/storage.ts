import { randomBytes } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { PutBlobResult } from "@vercel/blob";
import { del as vercelDel, put as vercelPut } from "@vercel/blob";
import { getStandaloneTranslator } from "@/lib/i18n";

const LOCAL_UPLOADS_ROOT = path.join(process.cwd(), "public", "uploads");
const LEADING_SLASHES_REGEX = /^\/+/;
const UPLOADS_PREFIX_REGEX = /^\/?uploads\/+/;

function normalizeRelativePathname(rawPathname: string): string {
  const withoutOrigin = rawPathname.startsWith("http")
    ? new URL(rawPathname).pathname
    : rawPathname;

  const trimmed = withoutOrigin
    .replace(UPLOADS_PREFIX_REGEX, "")
    .replace(LEADING_SLASHES_REGEX, "");

  const segments = trimmed
    .split("/")
    .filter(
      (segment) => segment.length > 0 && segment !== "." && segment !== "..",
    );

  return segments.join("/");
}

function appendRandomSuffix(relativePathname: string): string {
  const suffix = randomBytes(4).toString("hex");
  const parsed = path.posix.parse(relativePathname);
  const suffixedBase = `${parsed.name}-${suffix}${parsed.ext}`;

  return parsed.dir ? `${parsed.dir}/${suffixedBase}` : suffixedBase;
}

async function resolveInsideUploadsRoot(
  relativePathname: string,
): Promise<string> {
  const fullPath = path.resolve(LOCAL_UPLOADS_ROOT, relativePathname);
  const rootWithSep = `${LOCAL_UPLOADS_ROOT}${path.sep}`;

  if (fullPath !== LOCAL_UPLOADS_ROOT && !fullPath.startsWith(rootWithSep)) {
    const t = await getStandaloneTranslator("uploads");
    throw new Error(t("errors.invalidPath"));
  }

  return fullPath;
}

async function bodyToBytes(
  body: Parameters<typeof vercelPut>[1],
): Promise<Uint8Array> {
  if (typeof body === "string") {
    return new TextEncoder().encode(body);
  }
  if (body instanceof Uint8Array) {
    return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  }
  if (body instanceof ArrayBuffer) {
    return new Uint8Array(body);
  }
  if (ArrayBuffer.isView(body)) {
    return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  }
  if (body instanceof Blob) {
    return new Uint8Array(await body.arrayBuffer());
  }
  if (body instanceof ReadableStream) {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];

    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value) {
        chunks.push(
          value instanceof Uint8Array ? value : new Uint8Array(value),
        );
      }
    }

    return concatUint8Arrays(chunks);
  }

  // Node.js Readable / AsyncIterable fallback
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  for await (const chunk of body as AsyncIterable<Uint8Array | string>) {
    chunks.push(
      typeof chunk === "string" ? encoder.encode(chunk) : new Uint8Array(chunk),
    );
  }
  return concatUint8Arrays(chunks);
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  let totalLength = 0;
  for (const chunk of chunks) {
    totalLength += chunk.byteLength;
  }

  const combined = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return combined;
}

export async function put(
  pathname: Parameters<typeof vercelPut>[0],
  body: Parameters<typeof vercelPut>[1],
  options: Parameters<typeof vercelPut>[2],
): Promise<PutBlobResult> {
  if (process.env.NODE_ENV !== "development") {
    return await vercelPut(pathname, body, options);
  }

  const normalized = normalizeRelativePathname(pathname);
  if (!normalized) {
    const t = await getStandaloneTranslator("uploads");
    throw new Error(t("errors.emptyPathname"));
  }

  const shouldAddSuffix = options.addRandomSuffix !== false;
  const finalPathname = shouldAddSuffix
    ? appendRandomSuffix(normalized)
    : normalized;

  const destination = await resolveInsideUploadsRoot(finalPathname);
  await mkdir(path.dirname(destination), { recursive: true });

  const bytes = await bodyToBytes(body);
  await writeFile(destination, bytes);

  const url = `/uploads/${finalPathname}`;
  const filename = path.posix.basename(finalPathname);

  return {
    url,
    downloadUrl: url,
    pathname: finalPathname,
    contentType: options.contentType ?? "application/octet-stream",
    contentDisposition: `inline; filename="${filename}"`,
    etag: "",
  };
}

export async function del(
  urlOrPathname: Parameters<typeof vercelDel>[0],
  options?: Parameters<typeof vercelDel>[1],
): Promise<void> {
  if (process.env.NODE_ENV !== "development") {
    await vercelDel(urlOrPathname, options);
    return;
  }

  const targets = Array.isArray(urlOrPathname)
    ? urlOrPathname
    : [urlOrPathname];

  await Promise.all(
    targets.map(async (target) => {
      const normalized = normalizeRelativePathname(target);
      if (!normalized) {
        return;
      }
      const fullPath = await resolveInsideUploadsRoot(normalized);
      await rm(fullPath, { force: true });
    }),
  );
}
