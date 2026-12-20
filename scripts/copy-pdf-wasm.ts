import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const DEST_DIR = resolve(ROOT, "public/wasm");

const ASSETS = [
  {
    src: resolve(ROOT, "node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm"),
    dest: resolve(DEST_DIR, "qpdf.wasm"),
  },
  {
    src: resolve(
      ROOT,
      "node_modules/@wasmedia/wghostscript/dist/wghostscript.js",
    ),
    dest: resolve(DEST_DIR, "wghostscript.js"),
  },
  {
    src: resolve(
      ROOT,
      "node_modules/@wasmedia/wghostscript/dist/wghostscript.wasm",
    ),
    dest: resolve(DEST_DIR, "wghostscript.wasm"),
  },
];

mkdirSync(DEST_DIR, { recursive: true });

for (const asset of ASSETS) {
  if (!existsSync(asset.src)) {
    console.warn(`Skipping missing WASM asset: ${asset.src}`);
    continue;
  }
  mkdirSync(dirname(asset.dest), { recursive: true });
  copyFileSync(asset.src, asset.dest);
}

// Emit an ESM wrapper for qpdf.js so the browser Web Worker can import it
// purely at runtime from /wasm/qpdf.mjs without bundler Node-fs resolution.
const qpdfJsSrc = resolve(
  ROOT,
  "node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.js",
);
if (existsSync(qpdfJsSrc)) {
  const qpdfSource = readFileSync(qpdfJsSrc, "utf8");
  writeFileSync(
    resolve(DEST_DIR, "qpdf.mjs"),
    `${qpdfSource}\nexport default Module;\n`,
    "utf8",
  );
} else {
  console.warn(`Skipping missing WASM asset: ${qpdfJsSrc}`);
}
