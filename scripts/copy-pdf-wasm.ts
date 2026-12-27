import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const DEST_DIR = resolve(ROOT, "public/wasm");
const QPDF_RELEASE_DIR = resolve(ROOT, "native/qpdf/build/release");
const QPDF_DEV_DIR = resolve(ROOT, "native/qpdf/build/dev");

const qpdfSrcDir = existsSync(resolve(QPDF_RELEASE_DIR, "qpdf.wasm"))
  ? QPDF_RELEASE_DIR
  : QPDF_DEV_DIR;

const ASSETS = [
  {
    src: resolve(qpdfSrcDir, "qpdf.mjs"),
    dest: resolve(DEST_DIR, "qpdf.mjs"),
  },
  {
    src: resolve(qpdfSrcDir, "qpdf.wasm"),
    dest: resolve(DEST_DIR, "qpdf.wasm"),
  },
];

mkdirSync(DEST_DIR, { recursive: true });

for (const asset of ASSETS) {
  if (!existsSync(asset.src)) {
    continue;
  }
  mkdirSync(dirname(asset.dest), { recursive: true });
  copyFileSync(asset.src, asset.dest);
}
