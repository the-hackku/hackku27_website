/// <reference lib="webworker" />

import {
  buildQpdfOptimizeArgs,
  type PdfOptimizationStage,
} from "@/lib/pdf/pdfUtils";
import {
  PDF_TARGET_IMAGE_DPI,
  QPDF_JS_URL,
  QPDF_WASM_URL,
} from "@/types/client-constants";

interface QpdfFS {
  writeFile(path: string, data: Uint8Array): void;
  readFile(path: string): Uint8Array;
  unlink(path: string): void;
}

interface QpdfModuleInstance {
  FS: QpdfFS;
  callMain(args: string[]): number;
}

type QpdfModuleFactory = (opts: {
  locateFile(path: string): string;
  noInitialRun?: boolean;
  print?(text: string): void;
  printErr?(text: string): void;
}) => Promise<QpdfModuleInstance>;

type PdfWorkerRequest =
  | {
      id: number;
      type: "validate_and_qpdf";
      bytes: Uint8Array;
    }
  | {
      id: number;
      type: "optimize_images";
      bytes: Uint8Array;
      dpi?: number;
    };

type PdfWorkerResponse =
  | {
      id: number;
      type: "progress";
      stage: PdfOptimizationStage;
    }
  | {
      id: number;
      type: "success";
      bytes: Uint8Array;
      usedDeepOptimization: boolean;
      pageCount?: number;
    }
  | {
      id: number;
      type: "error";
      error: string;
    };

let qpdfPromise: Promise<QpdfModuleInstance> | null = null;
let qpdfPrintSink: ((text: string) => void) | null = null;

function getQpdf(): Promise<QpdfModuleInstance> {
  if (!qpdfPromise) {
    qpdfPromise = (async () => {
      const qpdfJsUrl = new URL(QPDF_JS_URL, self.location.origin).href;
      const wasmUrl = new URL(QPDF_WASM_URL, self.location.origin).href;
      const mod = (await import(/* webpackIgnore: true */ qpdfJsUrl)) as {
        default: QpdfModuleFactory;
      };
      const createModule = mod.default;
      return createModule({
        locateFile: () => wasmUrl,
        noInitialRun: true,
        print: (text) => {
          qpdfPrintSink?.(text);
        },
        printErr: () => {},
      });
    })().catch((err) => {
      qpdfPromise = null;
      throw err;
    });
  }
  return qpdfPromise;
}

function safeUnlink(qpdf: QpdfModuleInstance, path: string) {
  try {
    qpdf.FS.unlink(path);
  } catch {
    // Ignore if file doesn't exist
  }
}

function runQpdfMain(qpdf: QpdfModuleInstance, args: string[]): number {
  try {
    return qpdf.callMain(args);
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "status" in error &&
      typeof (error as { status: unknown }).status === "number"
    ) {
      return (error as { status: number }).status;
    }
    return 2;
  }
}

function validatePdfWithQpdf(
  qpdf: QpdfModuleInstance,
  inputPath: string,
): { ok: true } | { ok: false; error: string } {
  // qpdf --is-encrypted exits 0 if encrypted, 2 if not encrypted
  const encryptedExit = runQpdfMain(qpdf, ["--is-encrypted", inputPath]);
  if (encryptedExit === 0) {
    return {
      ok: false,
      error:
        "Password-protected or encrypted PDFs are not supported. Please remove the password and try again.",
    };
  }

  // qpdf --check exits 0 (ok), 3 (warnings, still valid), or 2 (error/invalid)
  const checkExit = runQpdfMain(qpdf, ["--check", inputPath]);
  if (checkExit !== 0 && checkExit !== 3) {
    return {
      ok: false,
      error:
        "This file is not a valid or readable PDF. Please re-export it and try again.",
    };
  }

  return { ok: true };
}

function getPdfPageCount(
  qpdf: QpdfModuleInstance,
  inputPath: string,
): number | undefined {
  const lines: string[] = [];
  qpdfPrintSink = (text) => {
    lines.push(text);
  };
  try {
    const exitCode = runQpdfMain(qpdf, ["--show-npages", inputPath]);
    if (exitCode !== 0 && exitCode !== 3) {
      return undefined;
    }
    const parsed = Number.parseInt(lines.join("\n").trim(), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  } finally {
    qpdfPrintSink = null;
  }
}

function optimizeBytesWithQpdf(
  qpdf: QpdfModuleInstance,
  inputBytes: Uint8Array,
  prefix: string,
): Uint8Array {
  const inPath = `/${prefix}-in.pdf`;
  const outPath = `/${prefix}-out.pdf`;
  try {
    qpdf.FS.writeFile(inPath, inputBytes);
    const exitCode = runQpdfMain(qpdf, buildQpdfOptimizeArgs(inPath, outPath));
    if (exitCode !== 0 && exitCode !== 3) {
      return inputBytes;
    }
    const outputBytes = qpdf.FS.readFile(outPath);
    if (outputBytes.byteLength === 0) {
      return inputBytes;
    }
    // Always keep a copy detached from Emscripten's WASM heap
    return new Uint8Array(outputBytes);
  } finally {
    safeUnlink(qpdf, inPath);
    safeUnlink(qpdf, outPath);
  }
}

function postProgress(id: number, stage: PdfOptimizationStage) {
  const msg: PdfWorkerResponse = { id, type: "progress", stage };
  self.postMessage(msg);
}

self.addEventListener(
  "message",
  async (event: MessageEvent<PdfWorkerRequest>) => {
    const req = event.data;
    const { id } = req;

    try {
      postProgress(id, "validating");
      const qpdf = await getQpdf();
      const checkPath = `/check-${id}.pdf`;
      let pageCount: number | undefined;

      try {
        qpdf.FS.writeFile(checkPath, req.bytes);
        const validation = validatePdfWithQpdf(qpdf, checkPath);
        if (!validation.ok) {
          const errMsg: PdfWorkerResponse = {
            id,
            type: "error",
            error: validation.error,
          };
          self.postMessage(errMsg);
          return;
        }
        pageCount = getPdfPageCount(qpdf, checkPath);
      } finally {
        safeUnlink(qpdf, checkPath);
      }

      if (req.type === "validate_and_qpdf") {
        postProgress(id, "optimizing_qpdf");
        const optimized = optimizeBytesWithQpdf(qpdf, req.bytes, `qpdf-${id}`);
        const best =
          optimized.byteLength < req.bytes.byteLength
            ? optimized
            : new Uint8Array(req.bytes);

        const response: PdfWorkerResponse = {
          id,
          type: "success",
          bytes: best,
          usedDeepOptimization: false,
          pageCount,
        };
        self.postMessage(response, [best.buffer]);
        return;
      }

      // Opt-in @libpdf/core image optimization & deduplication pass
      // (only loaded after QPDF confirms PDF is valid & unencrypted)
      postProgress(id, "loading_optimizer");
      const { optimizePdfWithLibPdf } = await import(
        "@/lib/pdf/libpdfOptimize"
      );

      postProgress(id, "optimizing_images");
      const { bytes: libpdfBytes } = await optimizePdfWithLibPdf(req.bytes, {
        dpi: req.dpi ?? PDF_TARGET_IMAGE_DPI,
      });

      postProgress(id, "optimizing_qpdf");
      const qpdfAfterLibPdf = optimizeBytesWithQpdf(
        qpdf,
        libpdfBytes,
        `libpdf-qpdf-${id}`,
      );
      const candidate =
        qpdfAfterLibPdf.byteLength < libpdfBytes.byteLength
          ? qpdfAfterLibPdf
          : new Uint8Array(libpdfBytes);
      const best =
        candidate.byteLength < req.bytes.byteLength
          ? candidate
          : new Uint8Array(req.bytes);

      const response: PdfWorkerResponse = {
        id,
        type: "success",
        bytes: best,
        usedDeepOptimization: true,
        pageCount,
      };
      self.postMessage(response, [best.buffer]);
    } catch (error) {
      const errMsg: PdfWorkerResponse = {
        id,
        type: "error",
        error:
          error instanceof Error
            ? error.message
            : "Failed to process PDF. Please try again.",
      };
      self.postMessage(errMsg);
    }
  },
);

export type { PdfWorkerRequest, PdfWorkerResponse };
