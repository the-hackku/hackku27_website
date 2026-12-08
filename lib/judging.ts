import { readFile } from "node:fs/promises";
import path from "node:path";

const JUDGING_WASM_VARIANT =
  process.env.NODE_ENV === "development" ? "dev" : "release";

const JUDGING_WASM_PATH = path.join(
  process.cwd(),
  "native",
  "judging",
  "build",
  JUDGING_WASM_VARIANT,
  "judging.wasm",
);

const WASM_PAGE_BYTES = 65_536;
const SIZE_MAX_U32 = 0xff_ff_ff_ff;

// Raw wasm32 exports from native/judging/include/judging.h.
interface WasmExports {
  memory: WebAssembly.Memory;
  heap_base(): number;
  status_string(status: number): number;
  track_config_default(outPtr: number): void;
  track_fit_scratch_bytes(
    projectCount: number,
    judgeCount: number,
    comparisonCount: number,
  ): number;
  track_fit(
    dataPtr: number,
    configPtr: number,
    isPhase1Snapshot: number,
    outPtr: number,
    scratchPtr: number,
    scratchBytes: number,
  ): number;
  uncertainty_config_default(outPtr: number): void;
  track_uncertainty_scratch_bytes(
    projectCount: number,
    judgeCount: number,
    comparisonCount: number,
  ): number;
  track_uncertainty(
    dataPtr: number,
    trackConfigPtr: number,
    configPtr: number,
    fitPtr: number,
    computePhi: number,
    seed: bigint,
    outPtr: number,
    scratchPtr: number,
    scratchBytes: number,
  ): number;
  blup_config_default(outPtr: number): void;
  challenge_blup_scratch_bytes(
    projectCount: number,
    judgeCount: number,
    challengeCount: number,
    entrantCount: number,
    observationCount: number,
  ): number;
  challenge_blup(
    dataPtr: number,
    configPtr: number,
    outPtr: number,
    scratchPtr: number,
    scratchBytes: number,
  ): number;
}

export type ComparisonRating = -2 | -1 | 1 | 2;

export interface TrackComparison {
  judge: number;
  projectA: number;
  projectB: number;
  rating: ComparisonRating;
}

export interface TrackData {
  projectCount: number;
  judgeCount: number;
  comparisons: readonly TrackComparison[];
  visited: readonly (readonly number[])[];
  podium: readonly (readonly number[])[];
}

export interface TrackConfig {
  lambda: number;
  lambdaBeta: number;
  podiumWeight: number;
  sigmaGamma: number;
  aTau: number;
  bTau: number;
  epsOuter: number;
  epsGrad: number;
  epsStep: number;
  epsBox: number;
  armijoC1: number;
  tauFloor: number;
  minObservations: number;
  maxOuterIters: number;
  maxInnerIters: number;
  maxBacktracks: number;
}

export interface TrackFitOptions {
  config?: Partial<TrackConfig>;
  isPhase1Snapshot?: boolean;
}

export interface TrackFitResult {
  theta: number[];
  gamma: number[];
  tau: number[];
  outerIterations: number;
  beta0: number;
  logPosterior: number;
  converged: boolean;
}

export interface UncertaintyConfig {
  phiMax: number;
  epsDen: number;
  captureThreshold: number;
  mcDraws: number;
  kTop: number;
  shortlistMin: number;
  shortlistMax: number;
}

export interface TrackUncertaintyOptions {
  trackConfig?: Partial<TrackConfig>;
  config?: Partial<UncertaintyConfig>;
  computePhi?: boolean;
  seed: bigint | number;
}

export interface TrackUncertaintyResult {
  sigma: number[];
  topKProbabilities: number[];
  order: number[];
  shortlist: number[];
  shortlistSize: number;
  phi: number;
  capture: number;
  phiNumerator: number;
  phiDenominator: number;
}

export interface BlupConfig {
  lambdaMu: number;
  lambdaU: number;
  lambdaV: number;
  entrantThreshold: number;
  advanceSmall: number;
  advanceLarge: number;
  flagZeroCount: number;
  rubricMax: number;
}

export interface BlupEntrant {
  challenge: number;
  project: number;
}

export interface BlupObservation {
  judge: number;
  challenge: number;
  project: number;
  integration: number;
  execution: number;
}

export interface BlupData {
  projectCount: number;
  judgeCount: number;
  challengeCount: number;
  entrants: readonly BlupEntrant[];
  observations: readonly BlupObservation[];
  theta?: readonly number[] | null;
  challengeTotalEntrants: readonly number[];
}

// biome-ignore lint/style/useExportsLast: interfaces need to be defined first
export interface BlupResult {
  challengeIntercepts: number[];
  judgeLeniency: number[];
  entrantMerit: number[];
  meanExecution: number[];
  observationCount: number[];
  zeroIntegrationJudges: number[];
  flagged: boolean[];
  rank: number[];
  advanced: boolean[];
  order: number[];
  challengeOffsets: number[];
  advanceCount: number[];
  activeChallengeCount: number;
  activeEntrantCount: number;
}

// Cached single WASM instance and bump-allocator state. Safe across async callers
// because each solver runs synchronously and resets heapTop before yielding.
let wasmExports: WasmExports | null = null;
let wasmLoadPromise: Promise<WasmExports> | null = null;
let heapBase = 0;
let heapTop = 0;

function ensureWasm(): Promise<WasmExports> {
  if (wasmExports) {
    return Promise.resolve(wasmExports);
  }
  if (!wasmLoadPromise) {
    wasmLoadPromise = (async () => {
      try {
        const fileBuffer = await readFile(JUDGING_WASM_PATH);
        const wasmBytes = new Uint8Array(fileBuffer);
        const module = new WebAssembly.Module(wasmBytes);
        const instance = new WebAssembly.Instance(module, {});
        const exports = instance.exports as unknown as WasmExports;
        wasmExports = exports;
        heapBase = exports.heap_base() >>> 0;
        heapTop = heapBase;
        return exports;
      } catch (error) {
        // Clear cached promise so a transient load failure can be retried.
        wasmLoadPromise = null;
        throw error;
      }
    })();
  }
  return wasmLoadPromise;
}

function getMemory(): WebAssembly.Memory {
  if (!wasmExports) {
    throw new Error("WASM module is not loaded");
  }
  return wasmExports.memory;
}

// Reclaims all bump-allocated inputs, outputs, and scratch memory after each synchronous WASM call.
function withHeapFrame<T>(callback: (exports: WasmExports) => T): T {
  if (!wasmExports) {
    throw new Error("WASM module is not loaded");
  }
  heapTop = heapBase;
  try {
    return callback(wasmExports);
  } finally {
    heapTop = heapBase;
  }
}

// Bump-allocates zero-initialized bytes in WASM linear memory, growing pages as needed.
// Callers must obtain a fresh DataView after allocating because memory.grow() detaches old buffers.
function allocBytes(byteLength: number, alignment = 8): number {
  const memory = getMemory();
  heapTop = Math.ceil(heapTop / alignment) * alignment;
  const pointer = heapTop;
  const size = Math.max(byteLength, 0);
  heapTop += size;
  const deficit = heapTop - memory.buffer.byteLength;
  if (deficit > 0) {
    memory.grow(Math.ceil(deficit / WASM_PAGE_BYTES));
  }
  if (size > 0) {
    new Uint8Array(memory.buffer, pointer, size).fill(0);
  }
  return pointer;
}

function getDataView(): DataView {
  return new DataView(getMemory().buffer);
}

// Copies a JS array into WASM linear memory; returns 0 (NULL) for empty arrays.
function writeInt32Array(values: ArrayLike<number>): number {
  if (values.length === 0) {
    return 0;
  }
  const pointer = allocBytes(values.length * 4, 4);
  new Int32Array(getMemory().buffer, pointer, values.length).set(values);
  return pointer;
}

function writeFloat64Array(values: ArrayLike<number>): number {
  if (values.length === 0) {
    return 0;
  }
  const pointer = allocBytes(values.length * 8, 8);
  new Float64Array(getMemory().buffer, pointer, values.length).set(values);
  return pointer;
}

// Copies output arrays out of WASM memory before the heap frame is reset.
function readInt32Array(pointer: number, length: number): number[] {
  if (length === 0) {
    return [];
  }
  return Array.from(new Int32Array(getMemory().buffer, pointer, length));
}

function readFloat64Array(pointer: number, length: number): number[] {
  if (length === 0) {
    return [];
  }
  return Array.from(new Float64Array(getMemory().buffer, pointer, length));
}

// Decodes the static NULL-terminated error string from the WASM module on non-zero status.
function assertStatusOk(
  exports: WasmExports,
  operation: string,
  status: number,
): void {
  if (status === 0) {
    return;
  }
  const messagePtr = exports.status_string(status) >>> 0;
  const bytes = new Uint8Array(getMemory().buffer);
  let end = messagePtr;
  while (end < bytes.length && bytes[end] !== 0) {
    end++;
  }
  const detail = messagePtr
    ? new TextDecoder().decode(bytes.subarray(messagePtr, end))
    : "unknown status";
  throw new Error(`${operation} failed (${status}): ${detail}`);
}

// Native *_scratch_bytes() returns SIZE_MAX (0xFFFFFFFF on wasm32) on negative dims or overflow.
function requireScratchSize(operation: string, rawSize: number): number {
  const byteCount = rawSize >>> 0;
  if (byteCount === SIZE_MAX_U32) {
    throw new Error(`${operation} failed: invalid dimensions or size overflow`);
  }
  return byteCount;
}

// Flattens variable-length per-judge lists into CSR (offsets[J + 1], items) layout expected by C.
function flattenCsr(lists: readonly (readonly number[])[]): {
  offsets: number[];
  items: number[];
} {
  const offsets: number[] = [0];
  const items: number[] = [];
  for (const list of lists) {
    for (const item of list) {
      items.push(item);
    }
    offsets.push(items.length);
  }
  return { offsets, items };
}

// Applies optional JS config overrides on top of a default-initialized C config struct.
function writeFields<T extends object>(
  pointer: number,
  values: Partial<T> | undefined,
  fields: readonly (readonly [keyof T, number, "f64" | "i32"])[],
): void {
  if (!values) {
    return;
  }
  const view = getDataView();
  for (const [key, offset, kind] of fields) {
    const value = values[key];
    if (typeof value !== "number") {
      continue;
    }
    if (kind === "f64") {
      view.setFloat64(pointer + offset, value, true);
    } else {
      view.setInt32(pointer + offset, value, true);
    }
  }
}

// Field byte offsets match the wasm32 struct layouts in native/judging/include/judging.h.
const TRACK_CONFIG_FIELDS = [
  ["lambda", 0, "f64"],
  ["lambdaBeta", 8, "f64"],
  ["podiumWeight", 16, "f64"],
  ["sigmaGamma", 24, "f64"],
  ["aTau", 32, "f64"],
  ["bTau", 40, "f64"],
  ["epsOuter", 48, "f64"],
  ["epsGrad", 56, "f64"],
  ["epsStep", 64, "f64"],
  ["epsBox", 72, "f64"],
  ["armijoC1", 80, "f64"],
  ["tauFloor", 88, "f64"],
  ["minObservations", 96, "i32"],
  ["maxOuterIters", 100, "i32"],
  ["maxInnerIters", 104, "i32"],
  ["maxBacktracks", 108, "i32"],
] as const;

const UNCERTAINTY_CONFIG_FIELDS = [
  ["phiMax", 0, "f64"],
  ["epsDen", 8, "f64"],
  ["captureThreshold", 16, "f64"],
  ["mcDraws", 24, "i32"],
  ["kTop", 28, "i32"],
  ["shortlistMin", 32, "i32"],
  ["shortlistMax", 36, "i32"],
] as const;

const BLUP_CONFIG_FIELDS = [
  ["lambdaMu", 0, "f64"],
  ["lambdaU", 8, "f64"],
  ["lambdaV", 16, "f64"],
  ["entrantThreshold", 24, "i32"],
  ["advanceSmall", 28, "i32"],
  ["advanceLarge", 32, "i32"],
  ["flagZeroCount", 36, "i32"],
  ["rubricMax", 40, "i32"],
] as const;

// Marshals room comparisons, visited sets, and podiums into a 48-byte `track_data` struct.
function writeTrackData(data: TrackData): number {
  if (
    data.visited.length !== data.judgeCount ||
    data.podium.length !== data.judgeCount
  ) {
    throw new Error("visited and podium arrays must match judgeCount");
  }

  const visited = flattenCsr(data.visited);
  const podium = flattenCsr(data.podium);
  const pointers = [
    writeInt32Array(data.comparisons.map((comparison) => comparison.judge)),
    writeInt32Array(data.comparisons.map((comparison) => comparison.projectA)),
    writeInt32Array(data.comparisons.map((comparison) => comparison.projectB)),
    writeInt32Array(data.comparisons.map((comparison) => comparison.rating)),
    writeInt32Array(visited.offsets),
    writeInt32Array(visited.items),
    writeInt32Array(podium.offsets),
    writeInt32Array(podium.items),
  ];

  const structPtr = allocBytes(48, 4);
  const view = getDataView();
  view.setInt32(structPtr + 0, data.projectCount, true);
  view.setInt32(structPtr + 4, data.judgeCount, true);
  view.setInt32(structPtr + 8, data.comparisons.length, true);
  view.setInt32(structPtr + 12, 0, true);
  for (let index = 0; index < pointers.length; index++) {
    view.setUint32(structPtr + 16 + index * 4, pointers[index], true);
  }
  return structPtr;
}

// Fits the room-level track ranking joint MAP model (ordered logistic + Plackett-Luce)
// via alternating exact Newton.
export async function fitTrackRanking(
  data: TrackData,
  options: TrackFitOptions = {},
): Promise<TrackFitResult> {
  await ensureWasm();
  return withHeapFrame((exports) => {
    const dataPtr = writeTrackData(data);
    const configPtr = allocBytes(112, 8);
    exports.track_config_default(configPtr);
    writeFields(configPtr, options.config, TRACK_CONFIG_FIELDS);

    // Output buffers and 40-byte `track_fit_result` struct.
    const thetaPtr =
      data.projectCount > 0 ? allocBytes(8 * data.projectCount) : 0;
    const gammaPtr = data.judgeCount > 0 ? allocBytes(8 * data.judgeCount) : 0;
    const tauPtr = data.judgeCount > 0 ? allocBytes(8 * data.judgeCount) : 0;
    const resultPtr = allocBytes(40, 8);
    const inputView = getDataView();
    inputView.setUint32(resultPtr + 0, thetaPtr, true);
    inputView.setUint32(resultPtr + 4, gammaPtr, true);
    inputView.setUint32(resultPtr + 8, tauPtr, true);

    const scratchBytes = requireScratchSize(
      "track_fit_scratch_bytes",
      exports.track_fit_scratch_bytes(
        data.projectCount,
        data.judgeCount,
        data.comparisons.length,
      ),
    );
    const scratchPtr = scratchBytes > 0 ? allocBytes(scratchBytes, 8) : 0;

    const status = exports.track_fit(
      dataPtr,
      configPtr,
      options.isPhase1Snapshot ? 1 : 0,
      resultPtr,
      scratchPtr,
      scratchBytes,
    );
    assertStatusOk(exports, "track_fit", status);

    const outputView = getDataView();
    return {
      theta: readFloat64Array(thetaPtr, data.projectCount),
      gamma: readFloat64Array(gammaPtr, data.judgeCount),
      tau: readFloat64Array(tauPtr, data.judgeCount),
      outerIterations: outputView.getInt32(resultPtr + 12, true),
      beta0: outputView.getFloat64(resultPtr + 16, true),
      logPosterior: outputView.getFloat64(resultPtr + 24, true),
      converged: outputView.getInt32(resultPtr + 32, true) !== 0,
    };
  });
}

// Computes judge-clustered variance inflation (phi), tempered Laplace covariance (sigma),
// Monte Carlo Top-K probabilities, and the adaptive finalist shortlist.
export async function computeTrackUncertainty(
  data: TrackData,
  fit: TrackFitResult,
  options: TrackUncertaintyOptions,
): Promise<TrackUncertaintyResult> {
  if (
    fit.theta.length !== data.projectCount ||
    fit.gamma.length !== data.judgeCount ||
    fit.tau.length !== data.judgeCount
  ) {
    throw new Error(
      "fit array lengths must match data.projectCount and data.judgeCount",
    );
  }

  await ensureWasm();
  return withHeapFrame((exports) => {
    const dataPtr = writeTrackData(data);
    const trackConfigPtr = allocBytes(112, 8);
    exports.track_config_default(trackConfigPtr);
    writeFields(trackConfigPtr, options.trackConfig, TRACK_CONFIG_FIELDS);

    const uncertaintyConfigPtr = allocBytes(40, 8);
    exports.uncertainty_config_default(uncertaintyConfigPtr);
    writeFields(
      uncertaintyConfigPtr,
      options.config,
      UNCERTAINTY_CONFIG_FIELDS,
    );

    // Pack the previously fitted parameters into a 40-byte `track_fit_result` struct.
    const fitThetaPtr = writeFloat64Array(fit.theta);
    const fitGammaPtr = writeFloat64Array(fit.gamma);
    const fitTauPtr = writeFloat64Array(fit.tau);
    const fitPtr = allocBytes(40, 8);
    let view = getDataView();
    view.setUint32(fitPtr + 0, fitThetaPtr, true);
    view.setUint32(fitPtr + 4, fitGammaPtr, true);
    view.setUint32(fitPtr + 8, fitTauPtr, true);
    view.setInt32(fitPtr + 12, fit.outerIterations, true);
    view.setFloat64(fitPtr + 16, fit.beta0, true);
    view.setFloat64(fitPtr + 24, fit.logPosterior, true);
    view.setInt32(fitPtr + 32, Number(fit.converged), true);
    view.setInt32(fitPtr + 36, 0, true);

    // Output buffers and 48-byte `uncertainty_result` struct.
    const { projectCount, judgeCount } = data;
    const sigmaPtr =
      projectCount > 0 ? allocBytes(8 * projectCount * projectCount) : 0;
    const topKPtr = projectCount > 0 ? allocBytes(8 * projectCount) : 0;
    const orderPtr = projectCount > 0 ? allocBytes(4 * projectCount, 4) : 0;
    const resultPtr = allocBytes(48, 8);
    view = getDataView();
    view.setUint32(resultPtr + 0, sigmaPtr, true);
    view.setUint32(resultPtr + 4, topKPtr, true);
    view.setUint32(resultPtr + 8, orderPtr, true);

    const scratchBytes = requireScratchSize(
      "track_uncertainty_scratch_bytes",
      exports.track_uncertainty_scratch_bytes(
        projectCount,
        judgeCount,
        data.comparisons.length,
      ),
    );
    const scratchPtr = scratchBytes > 0 ? allocBytes(scratchBytes, 8) : 0;

    const status = exports.track_uncertainty(
      dataPtr,
      trackConfigPtr,
      uncertaintyConfigPtr,
      fitPtr,
      options.computePhi === false ? 0 : 1,
      BigInt.asUintN(64, BigInt(options.seed)),
      resultPtr,
      scratchPtr,
      scratchBytes,
    );
    assertStatusOk(exports, "track_uncertainty", status);

    const outputView = getDataView();
    const order = readInt32Array(orderPtr, projectCount);
    const shortlistSize = outputView.getInt32(resultPtr + 12, true);
    return {
      sigma: readFloat64Array(sigmaPtr, projectCount * projectCount),
      topKProbabilities: readFloat64Array(topKPtr, projectCount),
      order,
      shortlist: order.slice(0, shortlistSize),
      shortlistSize,
      phi: outputView.getFloat64(resultPtr + 16, true),
      capture: outputView.getFloat64(resultPtr + 24, true),
      phiNumerator: outputView.getFloat64(resultPtr + 32, true),
      phiDenominator: outputView.getFloat64(resultPtr + 40, true),
    };
  });
}

// Solves room-pooled challenge BLUP ridge regression, ranks entrants per challenge,
// applies size-adaptive advancement, and computes zero-integration disqualification flags.
export async function computeChallengeBlup(
  data: BlupData,
  config?: Partial<BlupConfig>,
): Promise<BlupResult> {
  if (data.challengeTotalEntrants.length !== data.challengeCount) {
    throw new Error("challengeTotalEntrants length must match challengeCount");
  }
  if (data.theta && data.theta.length !== data.projectCount) {
    throw new Error("theta length must match projectCount");
  }

  await ensureWasm();
  return withHeapFrame((exports) => {
    const { projectCount, judgeCount, challengeCount } = data;
    const entrantCount = data.entrants.length;
    const observationCount = data.observations.length;

    const configPtr = allocBytes(48, 8);
    exports.blup_config_default(configPtr);
    writeFields(configPtr, config, BLUP_CONFIG_FIELDS);

    // Parallel input arrays for the 60-byte `blup_data` struct.
    const inputPointers = [
      writeInt32Array(data.entrants.map((entrant) => entrant.challenge)),
      writeInt32Array(data.entrants.map((entrant) => entrant.project)),
      writeInt32Array(
        data.observations.map((observation) => observation.judge),
      ),
      writeInt32Array(
        data.observations.map((observation) => observation.challenge),
      ),
      writeInt32Array(
        data.observations.map((observation) => observation.project),
      ),
      writeInt32Array(
        data.observations.map((observation) => observation.integration),
      ),
      writeInt32Array(
        data.observations.map((observation) => observation.execution),
      ),
      data.theta ? writeFloat64Array(data.theta) : 0,
      writeInt32Array(data.challengeTotalEntrants),
    ];

    const dataPtr = allocBytes(60, 4);
    let view = getDataView();
    const headerInts = [
      projectCount,
      judgeCount,
      challengeCount,
      entrantCount,
      observationCount,
      0,
    ];
    for (let index = 0; index < headerInts.length; index++) {
      view.setInt32(dataPtr + index * 4, headerInts[index], true);
    }
    for (let index = 0; index < inputPointers.length; index++) {
      view.setUint32(dataPtr + 24 + index * 4, inputPointers[index], true);
    }

    // 12 output arrays for the 56-byte `blup_result` struct: first 4 are f64 (8-byte aligned), rest i32.
    const outputSizes = [
      8 * challengeCount,
      8 * judgeCount,
      8 * entrantCount,
      8 * entrantCount,
      4 * entrantCount,
      4 * entrantCount,
      4 * entrantCount,
      4 * entrantCount,
      4 * entrantCount,
      4 * entrantCount,
      4 * (challengeCount + 1),
      4 * challengeCount,
    ];
    const outputPointers = outputSizes.map((byteSize, index) =>
      byteSize > 0 ? allocBytes(byteSize, index < 4 ? 8 : 4) : 0,
    );

    const resultPtr = allocBytes(56, 4);
    view = getDataView();
    for (let index = 0; index < outputPointers.length; index++) {
      view.setUint32(resultPtr + index * 4, outputPointers[index], true);
    }

    const scratchBytes = requireScratchSize(
      "challenge_blup_scratch_bytes",
      exports.challenge_blup_scratch_bytes(
        projectCount,
        judgeCount,
        challengeCount,
        entrantCount,
        observationCount,
      ),
    );
    const scratchPtr = scratchBytes > 0 ? allocBytes(scratchBytes, 8) : 0;

    const status = exports.challenge_blup(
      dataPtr,
      configPtr,
      resultPtr,
      scratchPtr,
      scratchBytes,
    );
    assertStatusOk(exports, "challenge_blup", status);

    const outputView = getDataView();
    return {
      challengeIntercepts: readFloat64Array(outputPointers[0], challengeCount),
      judgeLeniency: readFloat64Array(outputPointers[1], judgeCount),
      entrantMerit: readFloat64Array(outputPointers[2], entrantCount),
      meanExecution: readFloat64Array(outputPointers[3], entrantCount),
      observationCount: readInt32Array(outputPointers[4], entrantCount),
      zeroIntegrationJudges: readInt32Array(outputPointers[5], entrantCount),
      flagged: readInt32Array(outputPointers[6], entrantCount).map(
        (flag) => flag !== 0,
      ),
      rank: readInt32Array(outputPointers[7], entrantCount),
      advanced: readInt32Array(outputPointers[8], entrantCount).map(
        (flag) => flag !== 0,
      ),
      order: readInt32Array(outputPointers[9], entrantCount),
      challengeOffsets: readInt32Array(outputPointers[10], challengeCount + 1),
      advanceCount: readInt32Array(outputPointers[11], challengeCount),
      activeChallengeCount: outputView.getInt32(resultPtr + 48, true),
      activeEntrantCount: outputView.getInt32(resultPtr + 52, true),
    };
  });
}
