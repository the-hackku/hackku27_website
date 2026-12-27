"use client";

import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  Sparkles,
  XCircle,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import {
  optimizePdfImages,
  validateAndCleanPdf,
} from "@/lib/pdf/pdfOptimizerClient";
import {
  computeSpaceSavings,
  formatBytes,
  type PdfOptimizationStage,
  type PdfSpaceSavings,
} from "@/lib/pdf/pdfUtils";
import {
  PDF_MAX_UNOPTIMIZED_BYTES,
  PDF_TARGET_IMAGE_DPI,
} from "@/types/client-constants";

const STAGE_PROGRESS: Record<
  PdfOptimizationStage,
  { label: string; pct: number }
> = {
  validating: { label: "Validating PDF & checking encryption...", pct: 25 },
  optimizing_qpdf: {
    label: "Cleaning metadata & packing PDF streams...",
    pct: 75,
  },
  loading_optimizer: {
    label: "Loading image optimizer...",
    pct: 35,
  },
  optimizing_images: {
    label: `Compressing & deduplicating images (${PDF_TARGET_IMAGE_DPI} DPI)...`,
    pct: 65,
  },
  done: { label: "Optimization complete", pct: 100 },
};

interface PdfPreviewDialogProps {
  file: File | null;
  open: boolean;
  onOpenChange(open: boolean): void;
  onAccept(result: PdfAcceptedResult): void;
  preferredMaxPages?: number;
  initialUsedDeepOptimization?: boolean;
}

type DialogPhase =
  | "idle"
  | "validating"
  | "ready"
  | "optimizing_deep"
  | "error";

export interface PdfAcceptedResult {
  file: File;
  savings: PdfSpaceSavings;
  usedDeepOptimization: boolean;
}

export function PdfPreviewDialog({
  file,
  open,
  onOpenChange,
  onAccept,
  preferredMaxPages,
  initialUsedDeepOptimization = false,
}: PdfPreviewDialogProps) {
  const [phase, setPhase] = useState<DialogPhase>("idle");
  const [stage, setStage] = useState<PdfOptimizationStage>("validating");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [deepOptWarning, setDeepOptWarning] = useState<string | null>(null);
  const [originalBytes, setOriginalBytes] = useState<Uint8Array | null>(null);
  const [currentBytes, setCurrentBytes] = useState<Uint8Array | null>(null);
  const [pageCount, setPageCount] = useState<number | undefined>(undefined);
  const [usedDeepOptimization, setUsedDeepOptimization] = useState(
    initialUsedDeepOptimization,
  );
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const runIdRef = useRef(0);

  // Kick off QPDF validation & cleanup whenever a new file is opened in the dialog.
  useEffect(() => {
    if (!(open && file)) {
      return;
    }

    const runId = ++runIdRef.current;
    setPhase("validating");
    setStage("validating");
    setErrorMessage(null);
    setDeepOptWarning(null);
    setOriginalBytes(null);
    setCurrentBytes(null);
    setPageCount(undefined);
    setUsedDeepOptimization(initialUsedDeepOptimization);

    validateAndCleanPdf(file, (nextStage) => {
      if (runIdRef.current === runId) {
        setStage(nextStage);
      }
    })
      .then(({ originalBytes: orig, cleanedBytes, pageCount: pages }) => {
        if (runIdRef.current !== runId) {
          return;
        }
        setOriginalBytes(orig);
        setCurrentBytes(cleanedBytes);
        setPageCount(pages);
        setPhase("ready");
      })
      .catch((err: unknown) => {
        if (runIdRef.current !== runId) {
          return;
        }
        setErrorMessage(
          err instanceof Error
            ? err.message
            : "This PDF could not be validated. Please try another file.",
        );
        setPhase("error");
      });
  }, [open, file, initialUsedDeepOptimization]);

  // Manage Blob URL lifecycle for the live PDF preview iframe.
  useEffect(() => {
    if (!currentBytes) {
      setPreviewUrl(null);
      return;
    }
    const copy = new Uint8Array(currentBytes);
    const blob = new Blob([copy], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    setPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [currentBytes]);

  const savings = useMemo(() => {
    if (!(originalBytes && currentBytes)) {
      return null;
    }
    return computeSpaceSavings(
      originalBytes.byteLength,
      currentBytes.byteLength,
    );
  }, [originalBytes, currentBytes]);

  const isOverRecommendedSize = Boolean(
    currentBytes && currentBytes.byteLength > PDF_MAX_UNOPTIMIZED_BYTES,
  );
  const isOverPreferredPages =
    preferredMaxPages !== undefined &&
    pageCount !== undefined &&
    pageCount > preferredMaxPages;
  const isBusy = phase === "validating" || phase === "optimizing_deep";

  const handleRunDeepOptimization = async () => {
    if (!(currentBytes && originalBytes)) {
      return;
    }
    const runId = ++runIdRef.current;
    setPhase("optimizing_deep");
    setStage("loading_optimizer");
    setDeepOptWarning(null);

    try {
      const result = await optimizePdfImages(currentBytes, {
        dpi: PDF_TARGET_IMAGE_DPI,
        onStage: (nextStage) => {
          if (runIdRef.current === runId) {
            setStage(nextStage);
          }
        },
      });
      if (runIdRef.current !== runId) {
        return;
      }
      setCurrentBytes(result.bytes);
      setUsedDeepOptimization(true);
      setPhase("ready");
    } catch (err: unknown) {
      if (runIdRef.current !== runId) {
        return;
      }
      setDeepOptWarning(
        err instanceof Error
          ? err.message
          : "Image optimization failed. You can still use the cleaned PDF.",
      );
      setPhase("ready");
    }
  };

  const handleConfirm = () => {
    if (!(file && currentBytes && savings) || isOverRecommendedSize) {
      return;
    }
    const outputFile = new File([new Uint8Array(currentBytes)], file.name, {
      type: "application/pdf",
      lastModified: Date.now(),
    });
    onAccept({
      file: outputFile,
      savings,
      usedDeepOptimization,
    });
    onOpenChange(false);
  };

  const stageInfo = STAGE_PROGRESS[stage];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] w-[calc(100vw-1.5rem)] overflow-y-auto p-4 sm:max-w-3xl sm:p-6">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileText className="size-5 shrink-0" />
            <span className="truncate">{file?.name ?? "Resume Preview"}</span>
          </DialogTitle>
          <DialogDescription>
            Preview your PDF and optionally optimize its size before attaching
            it to your registration.
          </DialogDescription>
        </DialogHeader>

        {phase === "error" ? (
          <Alert variant="destructive">
            <XCircle />
            <AlertTitle>Unable to Use PDF</AlertTitle>
            <AlertDescription>{errorMessage}</AlertDescription>
          </Alert>
        ) : null}

        {isBusy ? (
          <div className="flex flex-col gap-3 rounded-lg border bg-muted/30 p-6">
            <div className="flex items-center gap-2 text-sm font-medium">
              <Spinner />
              <span>{stageInfo.label}</span>
            </div>
            <Progress value={stageInfo.pct} />
          </div>
        ) : null}

        {phase === "ready" && savings && currentBytes ? (
          <div className="flex flex-col gap-4">
            {/* Size & Space Savings Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/30 px-4 py-3">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="text-muted-foreground">Original:</span>
                <span className="font-medium">
                  {formatBytes(savings.originalBytes)}
                </span>
                <span className="text-muted-foreground">→</span>
                <span className="text-muted-foreground">Current:</span>
                <span className="font-semibold">
                  {formatBytes(savings.finalBytes)}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {savings.didShrink ? (
                  <Badge variant="default" className="gap-1">
                    <CheckCircle2 className="size-3.5" />
                    Saved {formatBytes(savings.savedBytes)} (
                    {savings.savedPercent}%)
                  </Badge>
                ) : (
                  <Badge variant="secondary">Already compact</Badge>
                )}
                {usedDeepOptimization ? (
                  <Badge variant="outline">Images optimized</Badge>
                ) : (
                  <Badge variant="outline">Structure cleaned</Badge>
                )}
              </div>
            </div>

            {/* Over 300 KB prompt — deep image optimization is strictly opt-in */}
            {isOverRecommendedSize && !usedDeepOptimization ? (
              <Alert>
                <AlertTriangle />
                <AlertTitle>
                  PDF is over {formatBytes(PDF_MAX_UNOPTIMIZED_BYTES)}
                </AlertTitle>
                <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <span>
                    Your PDF is {formatBytes(currentBytes.byteLength)}. Would
                    you like us to compress and deduplicate embedded images (
                    {PDF_TARGET_IMAGE_DPI} DPI) so it fits under the limit?
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    onClick={handleRunDeepOptimization}
                    className="shrink-0">
                    <Sparkles data-icon="inline-start" />
                    Optimize PDF
                  </Button>
                </AlertDescription>
              </Alert>
            ) : null}

            {/* Over 300 KB after optimization — still too large to attach */}
            {isOverRecommendedSize && usedDeepOptimization ? (
              <Alert variant="destructive">
                <XCircle />
                <AlertTitle>
                  PDF still exceeds {formatBytes(PDF_MAX_UNOPTIMIZED_BYTES)}
                </AlertTitle>
                <AlertDescription>
                  Even after optimization, this PDF is{" "}
                  {formatBytes(currentBytes.byteLength)}. Please reduce the file
                  size below {formatBytes(PDF_MAX_UNOPTIMIZED_BYTES)} (for
                  example, by removing large images) and try again.
                </AlertDescription>
              </Alert>
            ) : null}

            {/* Preferred max pages warning (non-blocking) */}
            {isOverPreferredPages ? (
              <Alert>
                <AlertTriangle />
                <AlertTitle>More pages than recommended</AlertTitle>
                <AlertDescription>
                  This PDF has {pageCount} pages, which is more than our
                  recommended {preferredMaxPages}{" "}
                  {preferredMaxPages === 1 ? "page" : "pages"}. You can still
                  use this PDF if you prefer.
                </AlertDescription>
              </Alert>
            ) : null}

            {/* Under 300 KB optional image compression */}
            {!(isOverRecommendedSize || usedDeepOptimization) ? (
              <div className="flex flex-col gap-2 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-col gap-0.5">
                  <span className="text-sm font-medium">
                    Want to shrink it even further?
                  </span>
                  <span className="text-xs text-muted-foreground">
                    Downsample embedded images to {PDF_TARGET_IMAGE_DPI} DPI and
                    deduplicate repeated images while keeping all text
                    selectable for recruiters and ATS.
                  </span>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleRunDeepOptimization}
                  className="shrink-0">
                  <Sparkles data-icon="inline-start" />
                  Optimize Images
                </Button>
              </div>
            ) : null}

            {deepOptWarning ? (
              <Alert variant="destructive">
                <AlertTriangle />
                <AlertTitle>Image Optimization Skipped</AlertTitle>
                <AlertDescription>{deepOptWarning}</AlertDescription>
              </Alert>
            ) : null}

            <Separator />

            {/* Live PDF Preview */}
            {previewUrl ? (
              <div className="overflow-hidden rounded-lg border bg-muted/20">
                <iframe
                  src={`${previewUrl}#toolbar=1&view=FitH`}
                  title={`Preview of ${file?.name ?? "PDF"}`}
                  className="h-[45vh] min-h-72 w-full bg-white"
                />
              </div>
            ) : null}
          </div>
        ) : null}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          {phase === "ready" ? (
            <Button
              type="button"
              onClick={handleConfirm}
              disabled={isOverRecommendedSize}>
              Use This PDF
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
