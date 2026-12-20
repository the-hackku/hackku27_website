export const GROUP_JOIN_CODE_COOKIE = "hackku_group_join_code";
export const GROUP_NEW_USER_COOKIE = "hackku_group_new_user";
export const GROUP_COOKIE_MAX_AGE_SECONDS = 600;

/** Target maximum PDF size (300 KB) before prompting the user for Ghostscript optimization. */
export const PDF_MAX_UNOPTIMIZED_BYTES = 300 * 1024;

/** Hard maximum PDF input size (25 MB) — files larger than this are rejected outright. */
export const PDF_MAX_INPUT_BYTES = 25 * 1024 * 1024;

/** Target image resolution (DPI) for Ghostscript downsampling. */
export const PDF_TARGET_IMAGE_DPI = 150;

export const QPDF_JS_URL = "/wasm/qpdf.mjs";
export const QPDF_WASM_URL = "/wasm/qpdf.wasm";
export const GHOSTSCRIPT_JS_URL = "/wasm/wghostscript.js";
