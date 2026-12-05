"use client";

import { CheckIcon, CopyIcon, DownloadIcon, Share2Icon } from "lucide-react";
import encodeQR from "qr";
import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

type QrFormat = "png" | "svg" | "webp" | "gif";

interface ShareBlogDialogProps {
  slug: string;
  title: string;
  published?: boolean;
  showQrCode?: boolean;
  open?: boolean;
  onOpenChange?(open: boolean): void;
  showTriggerButton?: boolean;
}

const FORMAT_LABELS: Record<QrFormat, string> = {
  png: "PNG Image (.png)",
  svg: "SVG Vector (.svg)",
  webp: "WebP Image (.webp)",
  gif: "GIF Image (.gif)",
};

function triggerBlobDownload(blob: Blob, filename: string) {
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(objectUrl);
}

function renderMatrixToCanvasBlob(
  url: string,
  mimeType: "image/png" | "image/webp",
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const matrix = encodeQR(url, "raw");
    const border = 2;
    const scale = 12;
    const size = (matrix.length + border * 2) * scale;

    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");

    if (!ctx) {
      reject(new Error("Canvas context unavailable."));
      return;
    }

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = "#000000";

    for (let y = 0; y < matrix.length; y += 1) {
      for (let x = 0; x < matrix[y].length; x += 1) {
        if (matrix[y][x]) {
          ctx.fillRect(
            (x + border) * scale,
            (y + border) * scale,
            scale,
            scale,
          );
        }
      }
    }

    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error("Failed to encode QR image."));
      }
    }, mimeType);
  });
}

export function ShareBlogDialog({
  slug,
  title,
  published = true,
  showQrCode = false,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  showTriggerButton = true,
}: ShareBlogDialogProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const [origin, setOrigin] = useState("");
  const [copied, setCopied] = useState(false);
  const [format, setFormat] = useState<QrFormat>("png");
  const urlInputId = useId();

  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : internalOpen;
  const setOpen = isControlled
    ? (next: boolean) => controlledOnOpenChange?.(next)
    : setInternalOpen;

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const shareUrl = origin ? `${origin}/blog/${slug}` : `/blog/${slug}`;
  const qrSvg =
    showQrCode && open && shareUrl
      ? encodeQR(shareUrl, "svg", { border: 2 })
      : "";
  const qrDataUri = qrSvg
    ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(qrSvg)}`
    : "";

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      toast.success("Link copied to clipboard.");
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Failed to copy link.");
    }
  }

  async function handleDownloadQr() {
    try {
      const filename = `blog_${slug}_qr.${format}`;

      if (format === "svg") {
        const svg = encodeQR(shareUrl, "svg", { border: 2 });
        triggerBlobDownload(
          new Blob([svg], { type: "image/svg+xml;charset=utf-8" }),
          filename,
        );
      } else if (format === "gif") {
        const gifBytes = encodeQR(shareUrl, "gif", { border: 2, scale: 8 });
        triggerBlobDownload(
          new Blob([new Uint8Array(gifBytes)], { type: "image/gif" }),
          filename,
        );
      } else {
        const mimeType = format === "webp" ? "image/webp" : "image/png";
        const blob = await renderMatrixToCanvasBlob(shareUrl, mimeType);
        triggerBlobDownload(blob, filename);
      }

      toast.success(`Downloaded ${filename}`);
    } catch {
      toast.error("Failed to download QR code.");
    }
  }

  return (
    <>
      {showTriggerButton ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setOpen(true)}>
          <Share2Icon data-icon="inline-start" />
          Share
        </Button>
      ) : null}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Share Post</DialogTitle>
            <DialogDescription className="truncate">
              {title || "Share this blog post"}
            </DialogDescription>
          </DialogHeader>

          <FieldGroup>
            {!published ? (
              <p className="rounded-md border bg-muted/50 px-3 py-2 text-muted-foreground text-xs">
                This post is currently a draft and will return 404 until
                published.
              </p>
            ) : null}

            <Field>
              <FieldLabel htmlFor={urlInputId}>Post URL</FieldLabel>
              <div className="flex items-center gap-2">
                <Input
                  id={urlInputId}
                  value={shareUrl}
                  readOnly
                  className="min-w-0 flex-1 font-mono text-xs"
                  onFocus={(e) => e.currentTarget.select()}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleCopy}>
                  {copied ? (
                    <CheckIcon data-icon="inline-start" />
                  ) : (
                    <CopyIcon data-icon="inline-start" />
                  )}
                  {copied ? "Copied" : "Copy"}
                </Button>
              </div>
            </Field>

            {showQrCode && qrDataUri ? (
              <Field>
                <FieldLabel>QR Code</FieldLabel>
                <div className="flex flex-col items-center gap-4 rounded-lg border bg-muted/20 p-4">
                  <div className="rounded-lg border bg-white p-3 shadow-xs">
                    {/* biome-ignore lint/performance/noImgElement: Inline SVG data URI for QR preview */}
                    <img
                      src={qrDataUri}
                      alt={`QR code for ${title}`}
                      className="size-44 sm:size-48"
                    />
                  </div>

                  <div className="flex w-full flex-col gap-2 sm:flex-row">
                    <Select
                      value={format}
                      onValueChange={(value) => {
                        if (value) {
                          setFormat(value as QrFormat);
                        }
                      }}>
                      <SelectTrigger className="w-full sm:flex-1">
                        <SelectValue>{FORMAT_LABELS[format]}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="png">
                            {FORMAT_LABELS.png}
                          </SelectItem>
                          <SelectItem value="svg">
                            {FORMAT_LABELS.svg}
                          </SelectItem>
                          <SelectItem value="webp">
                            {FORMAT_LABELS.webp}
                          </SelectItem>
                          <SelectItem value="gif">
                            {FORMAT_LABELS.gif}
                          </SelectItem>
                        </SelectGroup>
                      </SelectContent>
                    </Select>

                    <Button
                      type="button"
                      className="w-full sm:w-auto"
                      onClick={handleDownloadQr}>
                      <DownloadIcon data-icon="inline-start" />
                      Download
                    </Button>
                  </div>
                </div>
              </Field>
            ) : null}
          </FieldGroup>
        </DialogContent>
      </Dialog>
    </>
  );
}
