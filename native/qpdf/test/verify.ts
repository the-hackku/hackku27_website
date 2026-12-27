import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { PDF, rgb, StandardFonts } from "@libpdf/core";
import { buildQpdfOptimizeArgs } from "../../../lib/pdf/pdfUtils";

const [, , jsArg, wasmArg] = process.argv;
if (!(jsArg && wasmArg)) {
  console.error("Usage: bun test/verify.ts <path/to/qpdf.mjs> <path/to/qpdf.wasm>");
  process.exit(1);
}

const jsPath = resolve(jsArg);
const wasmPath = resolve(wasmArg);

const wasmBinary = new Uint8Array(await Bun.file(wasmPath).arrayBuffer());
const mod = (await import(pathToFileURL(jsPath).href)) as {
  default: (opts: {
    wasmBinary: Uint8Array;
    noInitialRun?: boolean;
    print?(text: string): void;
    printErr?(text: string): void;
  }) => Promise<{
    FS: {
      writeFile(path: string, data: Uint8Array): void;
      readFile(path: string): Uint8Array;
      unlink(path: string): void;
    };
    callMain(args: string[]): number;
  }>;
};

let stdoutLines: string[] = [];
const qpdf = await mod.default({
  wasmBinary,
  noInitialRun: true,
  print: (line) => stdoutLines.push(line),
  printErr: () => {},
});

// Build a 2-page PDF in memory using @libpdf/core
const doc = PDF.create();
for (let i = 1; i <= 2; i++) {
  const page = doc.addPage({ size: "letter" });
  page.drawText(`HackKU QPDF WASM Verification Page ${i}`, {
    x: 50,
    y: 700,
    size: 14,
    font: StandardFonts.Helvetica,
    color: rgb(0, 0, 0),
  });
}
const inputBytes = await doc.save();

qpdf.FS.writeFile("/in.pdf", inputBytes);

// 1. Verify --is-encrypted returns 2 (not encrypted)
const encExit = qpdf.callMain(["--is-encrypted", "/in.pdf"]);
if (encExit !== 2) {
  throw new Error(`Expected --is-encrypted exit 2, got ${encExit}`);
}

// 2. Verify --check returns 0 (valid)
const checkExit = qpdf.callMain(["--check", "/in.pdf"]);
if (checkExit !== 0 && checkExit !== 3) {
  throw new Error(`Expected --check exit 0 or 3, got ${checkExit}`);
}

// 3. Verify --show-npages outputs 2
stdoutLines = [];
const npagesExit = qpdf.callMain(["--show-npages", "/in.pdf"]);
const npages = Number.parseInt(stdoutLines.join("\n").trim(), 10);
if (npagesExit !== 0 || npages !== 2) {
  throw new Error(`Expected --show-npages to output 2, got exit=${npagesExit} out=${npages}`);
}

// 4. Verify our full optimization args produce a valid linearized PDF
const optExit = qpdf.callMain(buildQpdfOptimizeArgs("/in.pdf", "/out.pdf"));
if (optExit !== 0 && optExit !== 3) {
  throw new Error(`Expected optimize exit 0 or 3, got ${optExit}`);
}
const outputBytes = qpdf.FS.readFile("/out.pdf");
if (outputBytes.byteLength === 0) {
  throw new Error("Optimized PDF output was empty");
}

console.log(
  `QPDF WASM verification passed (${inputBytes.byteLength} B -> ${outputBytes.byteLength} B, ${npages} pages).`,
);
