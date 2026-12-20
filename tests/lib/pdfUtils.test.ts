import { describe, expect, it } from "bun:test";
import {
  buildGhostscriptArgs,
  buildQpdfOptimizeArgs,
  computeSpaceSavings,
  formatBytes,
  hasPdfMagicHeader,
  validatePdfFileBasics,
} from "@/lib/pdf/pdfUtils";
import {
  PDF_MAX_INPUT_BYTES,
  PDF_TARGET_IMAGE_DPI,
} from "@/types/client-constants";

describe("lib/pdf/pdfUtils", () => {
  describe("hasPdfMagicHeader", () => {
    it("accepts valid %PDF- magic bytes and rejects non-PDF or truncated headers", () => {
      const valid = new TextEncoder().encode("%PDF-1.7\n");
      const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
      const short = new TextEncoder().encode("%PDF");

      expect(hasPdfMagicHeader(valid)).toBe(true);
      expect(hasPdfMagicHeader(png)).toBe(false);
      expect(hasPdfMagicHeader(short)).toBe(false);
    });
  });

  describe("validatePdfFileBasics", () => {
    const validHeader = new TextEncoder().encode("%PDF-1.5");

    it("rejects non-PDF files, empty files, oversized files, and bad magic headers", () => {
      expect(
        validatePdfFileBasics({
          name: "resume.docx",
          type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          size: 1024,
        }).ok,
      ).toBe(false);

      expect(
        validatePdfFileBasics({
          name: "empty.pdf",
          type: "application/pdf",
          size: 0,
        }).ok,
      ).toBe(false);

      expect(
        validatePdfFileBasics({
          name: "huge.pdf",
          type: "application/pdf",
          size: PDF_MAX_INPUT_BYTES + 1,
        }).ok,
      ).toBe(false);

      expect(
        validatePdfFileBasics(
          { name: "fake.pdf", type: "application/pdf", size: 2048 },
          new TextEncoder().encode("<html>not a pdf</html>"),
        ).ok,
      ).toBe(false);
    });

    it("accepts a valid PDF within the hard input limit", () => {
      expect(
        validatePdfFileBasics(
          { name: "resume.pdf", type: "application/pdf", size: 512_000 },
          validHeader,
        ),
      ).toEqual({ ok: true });
    });
  });

  describe("buildGhostscriptArgs", () => {
    it("configures QPDF compatibility, 150 DPI downsampling, font subsetting/embedding, image deduplication, and never passes -dNoOutputFonts", () => {
      const args = buildGhostscriptArgs();

      expect(args).toContain("-dCompatibilityLevel=1.5");
      expect(args).toContain(`-dColorImageResolution=${PDF_TARGET_IMAGE_DPI}`);
      expect(args).toContain(`-dGrayImageResolution=${PDF_TARGET_IMAGE_DPI}`);
      expect(args).toContain(`-dMonoImageResolution=${PDF_TARGET_IMAGE_DPI}`);
      expect(args).toContain("-dDetectDuplicateImages=true");
      expect(args).toContain("-dEmbedAllFonts=true");
      expect(args).toContain("-dSubsetFonts=true");
      expect(args).toContain("-dCompressFonts=true");
      expect(args).not.toContain("-dNoOutputFonts");
    });
  });

  describe("buildQpdfOptimizeArgs", () => {
    it("linearizes, packs object streams, recompresses flate, and purges unreferenced resources and metadata", () => {
      const args = buildQpdfOptimizeArgs("/in.pdf", "/out.pdf");

      expect(args).toContain("--linearize");
      expect(args).toContain("--object-streams=generate");
      expect(args).toContain("--recompress-flate");
      expect(args).toContain("--remove-unreferenced-resources=yes");
      expect(args).toContain("--coalesce-contents");
      expect(args).toContain("--remove-metadata");
      expect(args.slice(-2)).toEqual(["/in.pdf", "/out.pdf"]);
    });
  });

  describe("computeSpaceSavings & formatBytes", () => {
    it("calculates positive savings and clamps non-shrinking outputs to zero", () => {
      expect(computeSpaceSavings(1000, 250)).toEqual({
        originalBytes: 1000,
        finalBytes: 250,
        savedBytes: 750,
        savedPercent: 75,
        didShrink: true,
      });

      expect(computeSpaceSavings(500, 520)).toEqual({
        originalBytes: 500,
        finalBytes: 520,
        savedBytes: 0,
        savedPercent: 0,
        didShrink: false,
      });
    });

    it("formats byte sizes cleanly across B, KB, and MB", () => {
      expect(formatBytes(512)).toBe("512 B");
      expect(formatBytes(300 * 1024)).toBe("300 KB");
      expect(formatBytes(2.5 * 1024 * 1024)).toBe("2.50 MB");
    });
  });
});
