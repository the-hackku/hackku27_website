import type {
  PdfWorkerRequest,
  PdfWorkerResponse,
} from "@/lib/pdf/pdfOptimizer.worker";
import {
  type PdfOptimizationStage,
  validatePdfFileBasics,
} from "@/lib/pdf/pdfUtils";

interface PendingJob {
  resolve(result: PdfOptimizationResult): void;
  reject(error: Error): void;
  onStage?(stage: PdfOptimizationStage): void;
}

type PdfWorkerPayload =
  | { type: "validate_and_qpdf"; bytes: Uint8Array }
  | { type: "optimize_images"; bytes: Uint8Array; dpi?: number };

let workerInstance: Worker | null = null;
let nextRequestId = 1;
const pendingJobs = new Map<number, PendingJob>();

/**
 * Lazily instantiates the PDF optimizer Web Worker on first use.
 * Neither QPDF nor @libpdf/core is loaded until a user selects/drops a PDF.
 */
function getOptimizerWorker(): Worker {
  if (!workerInstance) {
    workerInstance = new Worker(
      new URL("./pdfOptimizer.worker.ts", import.meta.url),
      { type: "module" },
    );

    workerInstance.addEventListener(
      "message",
      (event: MessageEvent<PdfWorkerResponse>) => {
        const msg = event.data;
        const job = pendingJobs.get(msg.id);
        if (!job) {
          return;
        }
        if (msg.type === "progress") {
          job.onStage?.(msg.stage);
          return;
        }
        pendingJobs.delete(msg.id);
        if (msg.type === "error") {
          job.reject(new Error(msg.error));
          return;
        }
        job.onStage?.("done");
        job.resolve({
          bytes: msg.bytes,
          usedDeepOptimization: msg.usedDeepOptimization,
          pageCount: msg.pageCount,
        });
      },
    );

    workerInstance.addEventListener("error", (event) => {
      const error = new Error(
        event.message || "PDF optimizer worker encountered an error.",
      );
      for (const [, job] of pendingJobs) {
        job.reject(error);
      }
      pendingJobs.clear();
      workerInstance?.terminate();
      workerInstance = null;
    });
  }

  return workerInstance;
}

function sendWorkerRequest(
  request: PdfWorkerPayload,
  onStage?: (stage: PdfOptimizationStage) => void,
): Promise<PdfOptimizationResult> {
  const id = nextRequestId++;
  const worker = getOptimizerWorker();
  // Copy bytes so the caller's original buffer remains intact if needed
  const payloadBytes = new Uint8Array(request.bytes);

  return new Promise<PdfOptimizationResult>((resolve, reject) => {
    pendingJobs.set(id, { resolve, reject, onStage });
    const message: PdfWorkerRequest = {
      ...request,
      id,
      bytes: payloadBytes,
    };
    worker.postMessage(message, [payloadBytes.buffer]);
  });
}

export interface PdfOptimizationResult {
  bytes: Uint8Array;
  usedDeepOptimization: boolean;
  pageCount?: number;
}

/**
 * Validates the selected PDF (header, hard size limit, encryption, structure)
 * and runs the QPDF optimization pass. Never loads @libpdf/core.
 */
export async function validateAndCleanPdf(
  file: File,
  onStage?: (stage: PdfOptimizationStage) => void,
): Promise<{
  originalBytes: Uint8Array;
  cleanedBytes: Uint8Array;
  pageCount?: number;
}> {
  const basicCheck = validatePdfFileBasics(file);
  if (!basicCheck.ok) {
    throw new Error(basicCheck.error);
  }

  const headerSlice = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const headerCheck = validatePdfFileBasics(file, headerSlice);
  if (!headerCheck.ok) {
    throw new Error(headerCheck.error);
  }

  const originalBytes = new Uint8Array(await file.arrayBuffer());
  const result = await sendWorkerRequest(
    { type: "validate_and_qpdf", bytes: originalBytes },
    onStage,
  );

  return {
    originalBytes,
    cleanedBytes: result.bytes,
    pageCount: result.pageCount,
  };
}

/**
 * Runs the opt-in @libpdf/core image downsampling, JPEG recompression, and
 * deduplication pass followed by QPDF cleanup.
 */
export function optimizePdfImages(
  bytes: Uint8Array,
  options?: {
    dpi?: number;
    onStage?(stage: PdfOptimizationStage): void;
  },
): Promise<PdfOptimizationResult> {
  return sendWorkerRequest(
    {
      type: "optimize_images",
      bytes,
      dpi: options?.dpi,
    },
    options?.onStage,
  );
}
