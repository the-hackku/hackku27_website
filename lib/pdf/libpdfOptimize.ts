import {
  PDF,
  PdfArray,
  PdfBool,
  PdfDict,
  PdfName,
  PdfNumber,
  PdfRef,
  PdfStream,
} from "@libpdf/core";
import { PDF_TARGET_IMAGE_DPI } from "@/types/client-constants";

const DEFAULT_JPEG_QUALITY = 0.8;
const MAX_PAGE_INCHES = 11;
const MIN_IMAGE_BYTES_TO_RECOMPRESS = 4 * 1024;

interface OptimizeLibPdfOptions {
  dpi?: number;
  jpegQuality?: number;
}

interface LibPdfOptimizeStats {
  imagesRecompressed: number;
  imagesDeduplicated: number;
  metadataEntriesRemoved: number;
}

function getFilterName(stream: PdfStream): string | null {
  const filter = stream.get("Filter");
  if (!filter) {
    return null;
  }
  if (filter instanceof PdfName) {
    return filter.value;
  }
  if (filter instanceof PdfArray && filter.length === 1) {
    const first = filter.at(0);
    if (first instanceof PdfName) {
      return first.value;
    }
  }
  return "UNSUPPORTED_MULTI_FILTER";
}

function getColorSpaceName(stream: PdfStream): string | null {
  const cs = stream.get("ColorSpace");
  if (cs instanceof PdfName) {
    return cs.value;
  }
  if (cs instanceof PdfArray && cs.length > 0) {
    const first = cs.at(0);
    if (first instanceof PdfName) {
      return first.value;
    }
  }
  return null;
}

function getNumberValue(dict: PdfDict, key: string): number | null {
  const val = dict.get(key);
  return val instanceof PdfNumber ? val.value : null;
}

async function hashImageStream(stream: PdfStream): Promise<string> {
  const width = getNumberValue(stream, "Width") ?? 0;
  const height = getNumberValue(stream, "Height") ?? 0;
  const bpc = getNumberValue(stream, "BitsPerComponent") ?? 0;
  const cs = getColorSpaceName(stream) ?? "";
  const filter = getFilterName(stream) ?? "";
  const hasSmask = stream.has("SMask") ? "1" : "0";
  const hasMask = stream.has("Mask") ? "1" : "0";

  const header = new TextEncoder().encode(
    `${width}x${height}:${bpc}:${cs}:${filter}:${hasSmask}:${hasMask}:`,
  );
  const raw = stream.data;
  const combined = new Uint8Array(header.byteLength + raw.byteLength);
  combined.set(header, 0);
  combined.set(raw, header.byteLength);

  const digest = await crypto.subtle.digest("SHA-256", combined);
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

function canUseOffscreenCanvas(): boolean {
  return (
    typeof OffscreenCanvas !== "undefined" &&
    typeof createImageBitmap !== "undefined"
  );
}

/**
 * Attempts to downsample and JPEG-recompress a single Image XObject stream.
 * Returns a replacement PdfStream only when the resulting JPEG is strictly smaller.
 * Safely skips images with transparency masks (/SMask, /Mask, /ImageMask) or
 * non-RGB/Grayscale color spaces so visual fidelity is never degraded.
 */
async function tryRecompressImageStream(
  stream: PdfStream,
  maxDimensionPx: number,
  jpegQuality: number,
): Promise<PdfStream | null> {
  if (!canUseOffscreenCanvas()) {
    return null;
  }

  if (stream.data.byteLength < MIN_IMAGE_BYTES_TO_RECOMPRESS) {
    return null;
  }

  // Skip masks, alpha channels, and custom decode arrays
  if (stream.has("SMask") || stream.has("Mask") || stream.has("Decode")) {
    return null;
  }
  const imageMask = stream.get("ImageMask");
  if (imageMask instanceof PdfBool && imageMask.value) {
    return null;
  }

  const width = getNumberValue(stream, "Width");
  const height = getNumberValue(stream, "Height");
  if (!(width && height) || width <= 0 || height <= 0) {
    return null;
  }

  const bpc = getNumberValue(stream, "BitsPerComponent");
  if (bpc !== null && bpc !== 8) {
    return null;
  }

  const colorSpace = getColorSpaceName(stream);
  if (colorSpace !== "DeviceRGB" && colorSpace !== "DeviceGray") {
    return null;
  }

  const filter = getFilterName(stream);
  let bitmap: ImageBitmap | null = null;

  try {
    if (filter === "DCTDecode") {
      const jpegBlob = new Blob([new Uint8Array(stream.data)], {
        type: "image/jpeg",
      });
      bitmap = await createImageBitmap(jpegBlob);
    } else if (filter === null || filter === "FlateDecode") {
      const decoded =
        filter === "FlateDecode" ? stream.getDecodedData() : stream.data;
      const channels = colorSpace === "DeviceRGB" ? 3 : 1;
      const expectedLength = width * height * channels;
      if (decoded.byteLength < expectedLength) {
        return null;
      }

      const rgba = new Uint8ClampedArray(width * height * 4);
      if (channels === 3) {
        for (let src = 0, dst = 0; src < expectedLength; src += 3, dst += 4) {
          rgba[dst] = decoded[src];
          rgba[dst + 1] = decoded[src + 1];
          rgba[dst + 2] = decoded[src + 2];
          rgba[dst + 3] = 255;
        }
      } else {
        for (let src = 0, dst = 0; src < expectedLength; src += 1, dst += 4) {
          const g = decoded[src];
          rgba[dst] = g;
          rgba[dst + 1] = g;
          rgba[dst + 2] = g;
          rgba[dst + 3] = 255;
        }
      }

      const imageData = new ImageData(rgba, width, height);
      bitmap = await createImageBitmap(imageData);
    } else {
      return null;
    }

    const largestSide = Math.max(width, height);
    const scale =
      largestSide > maxDimensionPx ? maxDimensionPx / largestSide : 1;
    const targetWidth = Math.max(1, Math.round(width * scale));
    const targetHeight = Math.max(1, Math.round(height * scale));

    const canvas = new OffscreenCanvas(targetWidth, targetHeight);
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return null;
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, targetWidth, targetHeight);

    const outBlob = await canvas.convertToBlob({
      type: "image/jpeg",
      quality: jpegQuality,
    });
    const jpegBytes = new Uint8Array(await outBlob.arrayBuffer());

    // Only keep the recompressed image if it is strictly smaller
    if (jpegBytes.byteLength >= stream.data.byteLength) {
      return null;
    }

    return PdfStream.fromDict(
      {
        Type: PdfName.of("XObject"),
        Subtype: PdfName.of("Image"),
        Width: PdfNumber.of(targetWidth),
        Height: PdfNumber.of(targetHeight),
        ColorSpace: PdfName.of("DeviceRGB"),
        BitsPerComponent: PdfNumber.of(8),
        Filter: PdfName.of("DCTDecode"),
        Length: PdfNumber.of(jpegBytes.byteLength),
      },
      jpegBytes,
    );
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

/**
 * Runs a pure-TypeScript `@libpdf/core` optimization pass:
 * 1. Strips non-resume application bloat (`/PieceInfo`, page `/Thumb`) while keeping text and structure intact.
 * 2. Downsamples oversized RGB/Grayscale images to the target DPI and recompresses as JPEG via OffscreenCanvas.
 * 3. Deduplicates identical Image XObjects across pages and Form XObjects so QPDF can purge orphaned copies.
 */
export async function optimizePdfWithLibPdf(
  inputBytes: Uint8Array,
  options?: OptimizeLibPdfOptions,
): Promise<{ bytes: Uint8Array; stats: LibPdfOptimizeStats }> {
  const dpi = options?.dpi ?? PDF_TARGET_IMAGE_DPI;
  const jpegQuality = options?.jpegQuality ?? DEFAULT_JPEG_QUALITY;
  const maxDimensionPx = Math.max(300, Math.round(MAX_PAGE_INCHES * dpi));

  const pdf = await PDF.load(inputBytes);
  const stats: LibPdfOptimizeStats = {
    imagesRecompressed: 0,
    imagesDeduplicated: 0,
    metadataEntriesRemoved: 0,
  };

  let modified = false;

  // Strip application-private /PieceInfo from document catalog if present
  const catalogDict = pdf.context.catalog.getDict();
  if (catalogDict.has("PieceInfo")) {
    catalogDict.delete("PieceInfo");
    stats.metadataEntriesRemoved += 1;
    modified = true;
  }

  const visitedForms = new Set<string>();
  const processedImageRefs = new Map<string, PdfRef>();
  const canonicalByHash = new Map<string, PdfRef>();

  const processResourcesDict = async (resources: PdfDict) => {
    const rawXObjects = resources.get("XObject");
    const xobjects =
      rawXObjects instanceof PdfRef
        ? pdf.context.resolve(rawXObjects)
        : rawXObjects;

    if (!(xobjects instanceof PdfDict)) {
      return;
    }

    for (const [name, entry] of xobjects) {
      if (!(entry instanceof PdfRef)) {
        continue;
      }

      const resolved = pdf.context.resolve(entry);
      if (!(resolved instanceof PdfStream)) {
        continue;
      }

      const subtype = resolved.get("Subtype");
      if (!(subtype instanceof PdfName)) {
        continue;
      }

      if (subtype.value === "Form") {
        const formKey = entry.toString();
        if (visitedForms.has(formKey)) {
          continue;
        }
        visitedForms.add(formKey);

        const rawFormRes = resolved.get("Resources");
        const formRes =
          rawFormRes instanceof PdfRef
            ? pdf.context.resolve(rawFormRes)
            : rawFormRes;
        if (formRes instanceof PdfDict) {
          await processResourcesDict(formRes);
        }
        continue;
      }

      if (subtype.value !== "Image") {
        continue;
      }

      const refKey = entry.toString();
      const cachedTarget = processedImageRefs.get(refKey);
      if (cachedTarget) {
        if (cachedTarget.toString() !== refKey) {
          xobjects.set(name, cachedTarget);
          modified = true;
        }
        continue;
      }

      let activeRef = entry;
      let activeStream = resolved;

      const recompressed = await tryRecompressImageStream(
        resolved,
        maxDimensionPx,
        jpegQuality,
      );
      if (recompressed) {
        activeRef = pdf.context.register(recompressed);
        activeStream = recompressed;
        stats.imagesRecompressed += 1;
        modified = true;
      }

      const fingerprint = await hashImageStream(activeStream);
      const existingCanonical = canonicalByHash.get(fingerprint);

      if (existingCanonical) {
        if (existingCanonical.toString() !== entry.toString()) {
          xobjects.set(name, existingCanonical);
          stats.imagesDeduplicated += 1;
          modified = true;
        }
        processedImageRefs.set(refKey, existingCanonical);
      } else {
        canonicalByHash.set(fingerprint, activeRef);
        processedImageRefs.set(refKey, activeRef);
        if (activeRef.toString() !== entry.toString()) {
          xobjects.set(name, activeRef);
          modified = true;
        }
      }
    }
  };

  for (const page of pdf.getPages()) {
    if (page.dict.has("Thumb")) {
      page.dict.delete("Thumb");
      stats.metadataEntriesRemoved += 1;
      modified = true;
    }
    if (page.dict.has("PieceInfo")) {
      page.dict.delete("PieceInfo");
      stats.metadataEntriesRemoved += 1;
      modified = true;
    }

    const rawResources = page.dict.get("Resources");
    const resources =
      rawResources instanceof PdfRef
        ? pdf.context.resolve(rawResources)
        : rawResources;
    if (resources instanceof PdfDict) {
      await processResourcesDict(resources);
    }
  }

  if (!modified) {
    return { bytes: inputBytes, stats };
  }

  const saved = await pdf.save({
    subsetFonts: true,
    compressStreams: true,
  });

  return { bytes: saved, stats };
}

export type { LibPdfOptimizeStats };
