import { describe, expect, it } from "bun:test";
import {
  PDF,
  PdfDict,
  PdfName,
  PdfNumber,
  PdfRef,
  PdfStream,
  rgb,
  StandardFonts,
} from "@libpdf/core";
import { optimizePdfWithLibPdf } from "@/lib/pdf/libpdfOptimize";

describe("lib/pdf/libpdfOptimize", () => {
  it("deduplicates identical Image XObjects across pages and strips /PieceInfo & /Thumb", async () => {
    const doc = PDF.create();
    const page1 = doc.addPage({ size: "letter" });
    const page2 = doc.addPage({ size: "letter" });

    page1.drawText("Resume Page 1", {
      x: 50,
      y: 700,
      size: 12,
      font: StandardFonts.Helvetica,
      color: rgb(0, 0, 0),
    });

    // Attach two separate indirect Image XObjects with identical bytes
    const pixelData = new Uint8Array(4 * 4 * 3).fill(128);
    const makeImageStream = () =>
      PdfStream.fromDict(
        {
          Type: PdfName.of("XObject"),
          Subtype: PdfName.of("Image"),
          Width: PdfNumber.of(4),
          Height: PdfNumber.of(4),
          ColorSpace: PdfName.of("DeviceRGB"),
          BitsPerComponent: PdfNumber.of(8),
        },
        pixelData,
      );

    const imgRef1 = doc.context.register(makeImageStream());
    const imgRef2 = doc.context.register(makeImageStream());

    const res1 = page1.getResources();
    const xobj1 = new PdfDict();
    xobj1.set("Im1", imgRef1);
    res1.set("XObject", xobj1);

    const res2 = page2.getResources();
    const xobj2 = new PdfDict();
    xobj2.set("Im2", imgRef2);
    res2.set("XObject", xobj2);

    // Add removable bloat
    doc.context.catalog.getDict().set("PieceInfo", new PdfDict());
    page1.dict.set("Thumb", imgRef1);

    const inputBytes = await doc.save();
    const { bytes: outputBytes, stats } =
      await optimizePdfWithLibPdf(inputBytes);

    expect(stats.imagesDeduplicated).toBe(1);
    expect(stats.metadataEntriesRemoved).toBe(2);

    // Reload and verify both pages now point to the exact same canonical Image XObject ref
    const reloaded = await PDF.load(outputBytes);
    expect(reloaded.getPageCount()).toBe(2);
    expect(reloaded.context.catalog.getDict().has("PieceInfo")).toBe(false);

    const p1 = reloaded.getPage(0);
    const p2 = reloaded.getPage(1);
    expect(p1?.dict.has("Thumb")).toBe(false);

    const getImgRef = (p: NonNullable<typeof p1>, key: string) => {
      const res = p.getResources();
      const rawX = res.get("XObject");
      const xdict = rawX instanceof PdfRef ? reloaded.context.resolve(rawX) : rawX;
      return xdict instanceof PdfDict ? xdict.get(key) : undefined;
    };

    const refA = getImgRef(p1!, "Im1");
    const refB = getImgRef(p2!, "Im2");
    expect(refA).toBeInstanceOf(PdfRef);
    expect(refB).toBeInstanceOf(PdfRef);
    expect(refA?.toString()).toBe(refB?.toString());
  });

  it("leaves a clean text-only PDF untouched without errors", async () => {
    const doc = PDF.create();
    const page = doc.addPage({ size: "letter" });
    page.drawText("Clean Resume", {
      x: 50,
      y: 700,
      size: 12,
      font: StandardFonts.Helvetica,
      color: rgb(0, 0, 0),
    });

    const inputBytes = await doc.save();
    const { bytes: outputBytes, stats } =
      await optimizePdfWithLibPdf(inputBytes);

    expect(stats.imagesRecompressed).toBe(0);
    expect(stats.imagesDeduplicated).toBe(0);
    expect(stats.metadataEntriesRemoved).toBe(0);
    expect(outputBytes).toBe(inputBytes);
  });
});
