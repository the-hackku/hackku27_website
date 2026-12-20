/// <reference lib="webworker" />

import type { QpdfInstance } from "@neslinesli93/qpdf-wasm";
import type { WGhostscriptInstance } from "@wasmedia/wghostscript";
import {
  buildGhostscriptArgs,
  buildQpdfOptimizeArgs,
  type PdfOptimizationStage,
} from "@/lib/pdf/pdfUtils";
import {
  GHOSTSCRIPT_JS_URL,
  PDF_TARGET_IMAGE_DPI,
  QPDF_JS_URL,
  QPDF_WASM_URL,
} from "@/types/client-constants";

interface QpdfExtendedFS {
  writeFile(path: string, data: Uint8Array): void;
  readFile(path: string): Uint8Array;
  unlink(path: string): void;
}

interface QpdfExtendedInstance extends Omit<QpdfInstance, "FS"> {
  FS: QpdfInstance["FS"] & QpdfExtendedFS;
}

type PdfWorkerRequest =
  | {
      id: number;
      type: "validate_and_qpdf";
      bytes: Uint8Array;
    }
  | {
      id: number;
      type: "optimize_with_ghostscript";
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
      usedGhostscript: boolean;
      pageCount?: number;
    }
  | {
      id: number;
      type: "error";
      error: string;
    };

let qpdfPromise: Promise<QpdfExtendedInstance> | null = null;
let qpdfPrintSink: ((text: string) => void) | null = null;
let gsPromise: Promise<WGhostscriptInstance> | null = null;

type QpdfModuleFactory = (opts: {
  locateFile(): string;
  noInitialRun?: boolean;
  print?(text: string): void;
  printErr?(text: string): void;
}) => Promise<QpdfExtendedInstance>;

function getQpdf(): Promise<QpdfExtendedInstance> {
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

function getGhostscript(): Promise<WGhostscriptInstance> {
  if (!gsPromise) {
    gsPromise = (async () => {
      const { initWGhostscript } = await import("@wasmedia/wghostscript");
      const wasmPath = new URL(GHOSTSCRIPT_JS_URL, self.location.origin).href;
      return initWGhostscript({ wasmPath });
    })().catch((err) => {
      gsPromise = null;
      throw err;
    });
  }
  return gsPromise;
}

function safeUnlink(qpdf: QpdfExtendedInstance, path: string) {
  try {
    qpdf.FS.unlink(path);
  } catch {
    // Ignore if file doesn't exist
  }
}

function runQpdfMain(qpdf: QpdfExtendedInstance, args: string[]): number {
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
  qpdf: QpdfExtendedInstance,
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
  qpdf: QpdfExtendedInstance,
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
  qpdf: QpdfExtendedInstance,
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
          usedGhostscript: false,
          pageCount,
        };
        self.postMessage(response, [best.buffer]);
        return;
      }

      // Opt-in Ghostscript pass (only loaded after QPDF confirms PDF is valid & unencrypted)
      postProgress(id, "loading_ghostscript");
      const gs = await getGhostscript();

      postProgress(id, "compressing_ghostscript");
      const gsOutputName = "gs-out.pdf";
      const gsArgs = buildGhostscriptArgs({
        dpi: req.dpi ?? PDF_TARGET_IMAGE_DPI,
        inputFile: "input.pdf",
        outputFile: gsOutputName,
      });
      const gsResult = await gs.execute(
        gsArgs,
        new Map([["input.pdf", req.bytes]]),
      );
      const gsBytes = gsResult.outputFiles.get(gsOutputName);
      if (gsResult.exitCode !== 0 || !gsBytes || gsBytes.byteLength === 0) {
        throw new Error(
          "Ghostscript could not optimize this PDF. You can still use the QPDF-cleaned version.",
        );
      }

      postProgress(id, "optimizing_qpdf");
      const qpdfAfterGs = optimizeBytesWithQpdf(qpdf, gsBytes, `gs-qpdf-${id}`);
      const gsCandidate =
        qpdfAfterGs.byteLength < gsBytes.byteLength
          ? qpdfAfterGs
          : new Uint8Array(gsBytes);
      const best =
        gsCandidate.byteLength < req.bytes.byteLength
          ? gsCandidate
          : new Uint8Array(req.bytes);

      const response: PdfWorkerResponse = {
        id,
        type: "success",
        bytes: best,
        usedGhostscript: true,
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
