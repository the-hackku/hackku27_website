import {
  PDF_MAX_INPUT_BYTES,
  PDF_TARGET_IMAGE_DPI,
} from "@/types/client-constants";

const PDF_MAGIC_BYTES = [0x25, 0x50, 0x44, 0x46, 0x2d] as const; // "%PDF-"

export type PdfOptimizationStage =
  | "validating"
  | "optimizing_qpdf"
  | "loading_ghostscript"
  | "compressing_ghostscript"
  | "done";

export interface PdfSpaceSavings {
  originalBytes: number;
  finalBytes: number;
  savedBytes: number;
  savedPercent: number;
  didShrink: boolean;
}

/**
 * Checks whether the leading bytes of a buffer start with the `%PDF-` magic header.
 */
export function hasPdfMagicHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength < PDF_MAGIC_BYTES.length) {
    return false;
  }
  for (let i = 0; i < PDF_MAGIC_BYTES.length; i++) {
    if (bytes[i] !== PDF_MAGIC_BYTES[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Performs fast synchronous validation before instantiating any Web Worker or WASM module.
 */
export function validatePdfFileBasics(
  file: { name: string; type: string; size: number },
  headerBytes?: Uint8Array,
): { ok: true } | { ok: false; error: string } {
  const isPdfMime = file.type === "application/pdf";
  const isPdfExt = file.name.toLowerCase().endsWith(".pdf");
  if (!(isPdfMime || isPdfExt)) {
    return { ok: false, error: "Please select a PDF file (.pdf)." };
  }

  if (file.size <= 0) {
    return { ok: false, error: "The selected PDF file is empty." };
  }

  if (file.size > PDF_MAX_INPUT_BYTES) {
    return {
      ok: false,
      error: `This PDF exceeds the maximum allowed size of ${formatBytes(PDF_MAX_INPUT_BYTES)}. Please compress or export a smaller file first.`,
    };
  }

  if (headerBytes && !hasPdfMagicHeader(headerBytes)) {
    return {
      ok: false,
      error: "This file does not appear to be a valid PDF.",
    };
  }

  return { ok: true };
}

/**
 * Builds the Ghostscript CLI arguments for resume PDF optimization:
 * - QPDF-compatible PDF 1.5 output
 * - Image downsampling to target DPI (default 150) & recompression
 * - Image deduplication
 * - Font embedding, subsetting, and compression (NEVER passes `-dNoOutputFonts`)
 */
export function buildGhostscriptArgs(options?: {
  dpi?: number;
  inputFile?: string;
  outputFile?: string;
}): string[] {
  const dpi = options?.dpi ?? PDF_TARGET_IMAGE_DPI;
  const inputFile = options?.inputFile ?? "input.pdf";
  const outputFile = options?.outputFile ?? "gs-out.pdf";

  return [
    "-dBATCH",
    "-dNOPAUSE",
    "-dSAFER",
    "-sDEVICE=pdfwrite",
    "-dCompatibilityLevel=1.5",
    "-dDetectDuplicateImages=true",
    "-dDownsampleColorImages=true",
    "-dColorImageDownsampleType=/Bicubic",
    `-dColorImageResolution=${dpi}`,
    "-dDownsampleGrayImages=true",
    "-dGrayImageDownsampleType=/Bicubic",
    `-dGrayImageResolution=${dpi}`,
    "-dDownsampleMonoImages=true",
    "-dMonoImageDownsampleType=/Bicubic",
    `-dMonoImageResolution=${dpi}`,
    "-dAutoFilterColorImages=false",
    "-dColorImageFilter=/DCTEncode",
    "-dJPEGQ=80",
    "-dAutoFilterGrayImages=false",
    "-dGrayImageFilter=/DCTEncode",
    "-dEmbedAllFonts=true",
    "-dSubsetFonts=true",
    "-dCompressFonts=true",
    "-dCompressStreams=true",
    `-sOutputFile=${outputFile}`,
    inputFile,
  ];
}

/**
 * Builds QPDF CLI arguments for linearization, stream/object-stream packing,
 * unreferenced resource cleanup, and stripping non-resume metadata bloat.
 */
export function buildQpdfOptimizeArgs(
  inputPath: string,
  outputPath: string,
): string[] {
  return [
    "--linearize",
    "--object-streams=generate",
    "--compress-streams=y",
    "--recompress-flate",
    "--compression-level=9",
    "--remove-unreferenced-resources=yes",
    "--coalesce-contents",
    "--remove-metadata",
    "--remove-page-labels",
    inputPath,
    outputPath,
  ];
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return "0 B";
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  const kb = bytes / 1024;
  if (kb < 1024) {
    return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  }
  const mb = kb / 1024;
  return `${mb.toFixed(2)} MB`;
}

export function computeSpaceSavings(
  originalBytes: number,
  finalBytes: number,
): PdfSpaceSavings {
  const savedBytes = Math.max(0, originalBytes - finalBytes);
  const savedPercent =
    originalBytes > 0 ? Math.round((savedBytes / originalBytes) * 100) : 0;
  return {
    originalBytes,
    finalBytes,
    savedBytes,
    savedPercent,
    didShrink: savedBytes > 0,
  };
}
