/**
 * @file verify.ts
 * @brief Numerical verification of `build/judging.wasm` against independent
 *        JavaScript reference implementations.
 *
 * Usage: `bun test/verify.ts build/judging.wasm`
 *
 * Verifies every routine specified in `docs/judging.md`:
 * - ABI contract: zero host imports, struct sizes, version, default configs,
 *   and scratch sizing / error codes.
 * - Track Ranking (Alternating Exact Newton): objective agreement, KKT
 *   stationarity via central finite differences, monotonic ascent, Phase 1
 *   snapshot guard, small-tau stability, and edge/error cases.
 * - Calibrated Uncertainty and Shortlist Selection: judge-clustered variance
 *   inflation (`phi`) numerator/denominator against a dense finite-difference
 *   reference, tempered Laplace covariance `Sigma`, Monte Carlo Top-K
 *   probabilities, determinism, and adaptive shortlist rules.
 * - Room-Pooled Challenge BLUP Scoring: dense normal-equations solve, ranking
 *   tie-break cascade, size-adaptive advancement, disqualification flags, and
 *   edge/error cases.
 */
const defaultWasmPath =
  process.env.NODE_ENV === "development"
    ? "build/dev/judging.wasm"
    : "build/release/judging.wasm";
const wasmPath = process.argv[2] ?? defaultWasmPath;
const bytes = await Bun.file(wasmPath).arrayBuffer();
const mod = new WebAssembly.Module(bytes);
const imports = WebAssembly.Module.imports(mod);
const { exports: ex } = new WebAssembly.Instance(mod, {});
const E = ex as Record<string, any>;
const memory = E.memory as WebAssembly.Memory;

let failures = 0;
let checks = 0;
function check(cond: boolean, msg: string) {
  checks++;
  if (!cond) {
    failures++;
    console.log(`  FAIL: ${msg}`);
  }
}
function close(a: number, b: number, tol: number, msg: string) {
  const err = Math.abs(a - b) / Math.max(1, Math.abs(b));
  check(err <= tol, `${msg}: got ${a}, want ${b} (rel err ${err.toExponential(2)})`);
  return err;
}

// Linear-memory bump allocator starting at the WASM module's exported heap base.
const heapBase = E.heap_base() >>> 0;
let top = heapBase;
function alloc(n: number, align = 8, fill = 0): number {
  top = Math.ceil(top / align) * align;
  const p = top;
  const len = Math.max(n, 0);
  top += len;
  const need = top - memory.buffer.byteLength;
  if (need > 0) memory.grow(Math.ceil(need / 65536));
  if (len > 0) new Uint8Array(memory.buffer, p, len).fill(fill);
  return p;
}
/** Poison scratch memory with 0xa5 to expose uninitialized reads. */
const allocScratch = (n: number) => alloc(n, 8, 0xa5);
const resetHeap = () => {
  top = heapBase;
};
const dv = () => new DataView(memory.buffer);
function i32s(arr: ArrayLike<number>): number {
  const p = alloc(arr.length * 4);
  new Int32Array(memory.buffer, p, arr.length).set(arr);
  return p;
}
function f64s(arr: ArrayLike<number>): number {
  const p = alloc(arr.length * 8);
  new Float64Array(memory.buffer, p, arr.length).set(arr);
  return p;
}
const readF64 = (p: number, n: number) => Array.from(new Float64Array(memory.buffer, p, n));
const readI32 = (p: number, n: number) => Array.from(new Int32Array(memory.buffer, p, n));
const scratchBytes = (v: number) => v >>> 0;

// Deterministic JS PRNG helpers for synthetic test datasets.
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gauss(r: () => number) {
  return Math.sqrt(-2 * Math.log(r() + 1e-300)) * Math.cos(2 * Math.PI * r());
}

// Synthetic track-room dataset generator and WASM marshalling helpers.
interface Track {
  N: number;
  J: number;
  comps: { j: number; a: number; b: number; r: number }[];
  visited: number[][];
  podium: number[][];
  truth: number[];
}

function makeTrack(N: number, J: number, visits: number, seed: number, opts: { inverted?: number[]; podium?: boolean } = {}): Track {
  const r = mulberry32(seed);
  const truth = Array.from({ length: N }, () => gauss(r) * 1.2);
  const comps: Track["comps"] = [];
  const visited: number[][] = [];
  const podium: number[][] = [];
  for (let j = 0; j < J; j++) {
    const perm = Array.from({ length: N }, (_, i) => i).sort(() => r() - 0.5);
    const v = perm.slice(0, Math.min(visits, N));
    visited.push(v);
    const sign = opts.inverted?.includes(j) ? -1 : 1;
    const taste = v.map(() => gauss(r) * 0.4);
    for (let i = 1; i < v.length; i++) {
      const x = sign * (truth[v[i]] - truth[v[i - 1]] + taste[i] - taste[i - 1]) + 0.15 + gauss(r) * 0.6;
      const rr = x > 1.2 ? 2 : x > 0 ? 1 : x > -1.2 ? -1 : -2;
      comps.push({ j, a: v[i], b: v[i - 1], r: rr });
    }
    if (opts.podium === false || j % 7 === 6) {
      podium.push([]);
    } else {
      const order = v.map((p, i) => ({ p, s: sign * (truth[p] + taste[i]) + gauss(r) * 0.3 })).sort((x, y) => y.s - x.s);
      podium.push(order.slice(0, Math.min(4, v.length)).map((o) => o.p));
    }
  }
  return { N, J, comps, visited, podium, truth };
}

function csr(lists: number[][]) {
  const off = [0];
  const items: number[] = [];
  for (const l of lists) {
    items.push(...l);
    off.push(items.length);
  }
  return { off, items };
}

function writeTrack(t: Track): number {
  const v = csr(t.visited);
  const pd = csr(t.podium);
  const ptrs = [
    i32s(t.comps.map((c) => c.j)),
    i32s(t.comps.map((c) => c.a)),
    i32s(t.comps.map((c) => c.b)),
    i32s(t.comps.map((c) => c.r)),
    i32s(v.off),
    i32s(v.items),
    i32s(pd.off),
    i32s(pd.items),
  ];
  const p = alloc(48);
  const d = dv();
  d.setInt32(p, t.N, true);
  d.setInt32(p + 4, t.J, true);
  d.setInt32(p + 8, t.comps.length, true);
  d.setInt32(p + 12, 0, true);
  ptrs.forEach((q, i) => d.setUint32(p + 16 + 4 * i, q, true));
  return p;
}

interface TrackCfg {
  lambda: number;
  lambda_beta: number;
  w: number;
  sigma_gamma: number;
  a_tau: number;
  b_tau: number;
}
function readTrackCfg(p: number): TrackCfg {
  const d = dv();
  return {
    lambda: d.getFloat64(p, true),
    lambda_beta: d.getFloat64(p + 8, true),
    w: d.getFloat64(p + 16, true),
    sigma_gamma: d.getFloat64(p + 24, true),
    a_tau: d.getFloat64(p + 32, true),
    b_tau: d.getFloat64(p + 40, true),
  };
}

// Independent JS reference for the ordered logistic + Plackett-Luce joint MAP objective.
const sig = (u: number) => 1 / (1 + Math.exp(-u));
function compLL(x: number, tau: number, r: number) {
  if (r === 2) return Math.log(sig(x - tau));
  if (r === 1) return Math.log(sig(x) - sig(x - tau));
  if (r === -1) return Math.log(sig(x + tau) - sig(x));
  return Math.log(1 - sig(x + tau));
}
function judgeLL(t: Track, cfg: TrackCfg, j: number, theta: number[], beta: number, g: number, tau: number) {
  let s = 0;
  for (const c of t.comps) if (c.j === j) s += compLL(g * (theta[c.a] - theta[c.b] + beta), tau, c.r);
  const pod = t.podium[j];
  const removed = new Set<number>();
  for (const pi of pod) {
    const risk = t.visited[j].filter((q) => !removed.has(q));
    const mx = Math.max(...risk.map((q) => g * theta[q]));
    const lse = mx + Math.log(risk.reduce((acc, q) => acc + Math.exp(g * theta[q] - mx), 0));
    s += cfg.w * (g * theta[pi] - lse);
    removed.add(pi);
  }
  return s;
}
function judgePrior(cfg: TrackCfg, g: number, tau: number) {
  return -((1 - g) ** 2) / (2 * cfg.sigma_gamma ** 2) + (cfg.a_tau - 1) * Math.log(tau) - cfg.b_tau * tau;
}
function objective(t: Track, cfg: TrackCfg, theta: number[], beta: number, gam: number[], tau: number[]) {
  let s = 0;
  for (let j = 0; j < t.J; j++) s += judgeLL(t, cfg, j, theta, beta, gam[j], tau[j]) + judgePrior(cfg, gam[j], tau[j]);
  return s - 0.5 * cfg.lambda * theta.reduce((a, v) => a + v * v, 0) - 0.5 * cfg.lambda_beta * beta * beta;
}

// Dense linear algebra reference helpers.
function cholesky(A: number[][]) {
  const n = A.length;
  const L = A.map(() => new Array(n).fill(0));
  for (let j = 0; j < n; j++) {
    let d = A[j][j];
    for (let k = 0; k < j; k++) d -= L[j][k] ** 2;
    L[j][j] = Math.sqrt(d);
    for (let i = j + 1; i < n; i++) {
      let s = A[i][j];
      for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k];
      L[i][j] = s / L[j][j];
    }
  }
  return L;
}
function inverse(A: number[][]) {
  const n = A.length;
  const M = A.map((row, i) => [...row, ...Array.from({ length: n }, (_, k) => (k === i ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]];
    const d = M[c][c];
    for (let k = 0; k < 2 * n; k++) M[c][k] /= d;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c];
      if (f !== 0) for (let k = 0; k < 2 * n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row) => row.slice(n));
}
const matmul = (A: number[][], B: number[][]) => A.map((row) => B[0].map((_, k) => row.reduce((s, v, t) => s + v * B[t][k], 0)));
const transpose = (A: number[][]) => A[0].map((_, k) => A.map((row) => row[k]));
const trace = (A: number[][]) => A.reduce((s, row, i) => s + row[i], 0);

// WASM invocation wrappers for track fitting and uncertainty estimation.
function trackConfig(phase1 = false) {
  const p = alloc(112);
  E.track_config_default(p);
  return { p, phase1 };
}

function runFit(t: Track, phase1: boolean, cfgPtr?: number) {
  const cfg = cfgPtr ?? trackConfig().p;
  const data = writeTrack(t);
  const theta = alloc(8 * t.N);
  const gamma = alloc(8 * t.J);
  const tau = alloc(8 * t.J);
  const res = alloc(40);
  const d = dv();
  d.setUint32(res, theta, true);
  d.setUint32(res + 4, gamma, true);
  d.setUint32(res + 8, tau, true);
  const sb = scratchBytes(E.track_fit_scratch_bytes(t.N, t.J, t.comps.length));
  const scratch = allocScratch(sb);
  const t0 = performance.now();
  const st = E.track_fit(data, cfg, phase1 ? 1 : 0, res, scratch, sb);
  const ms = performance.now() - t0;
  const d2 = dv();
  return {
    st,
    ms,
    data,
    cfg,
    res,
    sb,
    theta: readF64(theta, t.N),
    gamma: readF64(gamma, t.J),
    tau: readF64(tau, t.J),
    iters: d2.getInt32(res + 12, true),
    beta: d2.getFloat64(res + 16, true),
    logpost: d2.getFloat64(res + 24, true),
    converged: d2.getInt32(res + 32, true),
  };
}

function uncConfig(over: Partial<{ mc: number; k: number; smin: number; smax: number }> = {}) {
  const p = alloc(40);
  E.uncertainty_config_default(p);
  const d = dv();
  if (over.mc !== undefined) d.setInt32(p + 24, over.mc, true);
  if (over.k !== undefined) d.setInt32(p + 28, over.k, true);
  if (over.smin !== undefined) d.setInt32(p + 32, over.smin, true);
  if (over.smax !== undefined) d.setInt32(p + 36, over.smax, true);
  return p;
}

function runUnc(t: Track, fit: ReturnType<typeof runFit>, computePhi: boolean, seed: bigint, ucfg = uncConfig()) {
  const N = t.N;
  const sigma = alloc(8 * N * N);
  const q = alloc(8 * N);
  const order = alloc(4 * N);
  const res = alloc(48);
  const d = dv();
  d.setUint32(res, sigma, true);
  d.setUint32(res + 4, q, true);
  d.setUint32(res + 8, order, true);
  const sb = scratchBytes(E.track_uncertainty_scratch_bytes(N, t.J, t.comps.length));
  const scratch = allocScratch(sb);
  const t0 = performance.now();
  const st = E.track_uncertainty(fit.data, fit.cfg, ucfg, fit.res, computePhi ? 1 : 0, seed, res, scratch, sb);
  const ms = performance.now() - t0;
  const d2 = dv();
  return {
    st,
    ms,
    sb,
    sigma: readF64(sigma, N * N),
    q: readF64(q, N),
    order: readI32(order, N),
    size: d2.getInt32(res + 12, true),
    phi: d2.getFloat64(res + 16, true),
    capture: d2.getFloat64(res + 24, true),
    num: d2.getFloat64(res + 32, true),
    den: d2.getFloat64(res + 40, true),
  };
}

/**
 * ABI & default configuration verification:
 * - Confirms the freestanding WASM module has zero host imports.
 * - Verifies `struct_size()` matches the documented wasm32 byte sizes for all
 *   8 ABI structs and returns 0 for an unknown struct ID.
 * - Verifies `abi_version()` equals 1.
 * - Verifies all three `*_scratch_bytes()` functions return `SIZE_MAX`
 *   (`0xFFFFFFFF` on wasm32) when given negative dimensions.
 */
console.log("ABI & defaults");
check(imports.length === 0, `module must have zero imports, found ${JSON.stringify(imports)}`);
const expectedSizes = [48, 112, 40, 40, 48, 48, 60, 56];
expectedSizes.forEach((s, i) => check(E.struct_size(i) === s, `struct ${i} size ${E.struct_size(i)} != ${s}`));
check(E.struct_size(99) === 0, "unknown struct id -> 0");
check(E.abi_version() === 1, "abi version");
check(E.track_fit_scratch_bytes(-1, 0, 0) >>> 0 === 0xffffffff, "negative dims -> SIZE_MAX");
check(E.track_uncertainty_scratch_bytes(0, -1, 0) >>> 0 === 0xffffffff, "unc negative dims -> SIZE_MAX");
check(E.challenge_blup_scratch_bytes(0, 0, 0, -1, 0) >>> 0 === 0xffffffff, "blup negative dims -> SIZE_MAX");
console.log(`  exports: ${WebAssembly.Module.exports(mod).map((e) => e.name).join(", ")}`);

{
  /**
   * Default hyperparameter verification:
   * Confirms `track_config_default`, `uncertainty_config_default`, and
   * `blup_config_default` populate the exact tuned values documented in
   * `docs/judging.md` ("Tuned Hyperparameters").
   */
  resetHeap();
  const tc = alloc(112);
  E.track_config_default(tc);
  const d = dv();
  close(d.getFloat64(tc + 0, true), 0.30, 0, "default lambda");
  close(d.getFloat64(tc + 8, true), 1.0, 0, "default lambda_beta");
  close(d.getFloat64(tc + 16, true), 0.75, 0, "default podium_weight");
  close(d.getFloat64(tc + 24, true), 0.75, 0, "default sigma_gamma");
  close(d.getFloat64(tc + 32, true), 10.0, 0, "default a_tau");
  close(d.getFloat64(tc + 40, true), 7.5, 0, "default b_tau");
  close(d.getFloat64(tc + 48, true), 1e-7, 0, "default eps_outer");
  close(d.getFloat64(tc + 56, true), 1e-9, 0, "default eps_grad");
  close(d.getFloat64(tc + 64, true), 1e-9, 0, "default eps_step");
  close(d.getFloat64(tc + 72, true), 1e-12, 0, "default eps_box");
  close(d.getFloat64(tc + 80, true), 1e-4, 0, "default armijo_c1");
  close(d.getFloat64(tc + 88, true), 1e-9, 0, "default tau_floor");
  check(d.getInt32(tc + 96, true) === 6, "default c_min_obs");
  check(d.getInt32(tc + 100, true) === 15, "default max_outer_iters");
  check(d.getInt32(tc + 104, true) === 25, "default max_inner_iters");

  const uc = alloc(40);
  E.uncertainty_config_default(uc);
  const d2 = dv();
  close(d2.getFloat64(uc + 0, true), 2.5, 0, "default phi_max");
  close(d2.getFloat64(uc + 8, true), 1e-12, 0, "default eps_den");
  close(d2.getFloat64(uc + 16, true), 0.95, 0, "default capture_threshold");
  check(d2.getInt32(uc + 24, true) === 4000, "default mc_draws");
  check(d2.getInt32(uc + 28, true) === 3, "default k_top");
  check(d2.getInt32(uc + 32, true) === 4, "default shortlist_min");
  check(d2.getInt32(uc + 36, true) === 5, "default shortlist_max");

  const bc = alloc(48);
  E.blup_config_default(bc);
  const d3 = dv();
  close(d3.getFloat64(bc + 0, true), 1e-8, 0, "default lambda_mu");
  close(d3.getFloat64(bc + 8, true), 2.0, 0, "default lambda_u");
  close(d3.getFloat64(bc + 16, true), 1.0, 0, "default lambda_v");
  check(d3.getInt32(bc + 24, true) === 25, "default n_thresh");
  check(d3.getInt32(bc + 28, true) === 2, "default advance_small");
  check(d3.getInt32(bc + 32, true) === 3, "default advance_large");
  check(d3.getInt32(bc + 36, true) === 2, "default flag_zero_count");
  check(d3.getInt32(bc + 40, true) === 3, "default rubric_max");
}

/**
 * Track Ranking (Alternating Exact Newton) verification:
 * Tests `track_fit()` on a synthetic 30-project, 12-judge room containing one
 * button-inverted judge (`j = 3`) and partial Phase 2 podium dropouts.
 * Verifies:
 * 1. Solver convergence and exact agreement with the independent JS MAP objective.
 * 2. First-order optimality (`grad_psi ~ 0`) and KKT box conditions on
 *    `(gamma_j, tau_j)` via central finite differences.
 * 3. Strong positive correlation between recovered `theta` and latent truth,
 *    and automatic downweighting of the inverted judge (`gamma[3] < 0.3`).
 */
console.log("Algorithm 1: track fit");
{
  resetHeap();
  const t = makeTrack(30, 12, 12, 42, { inverted: [3] });
  const fit = runFit(t, false);
  check(fit.st === 0, `status ${fit.st}`);
  check(fit.converged === 1, `converged (iters ${fit.iters})`);
  const cfg = readTrackCfg(fit.cfg);
  const L = objective(t, cfg, fit.theta, fit.beta, fit.gamma, fit.tau);
  close(fit.logpost, L, 1e-10, "log posterior matches JS objective");

  // Finite-difference check of stationarity in psi and KKT box conditions in (gamma, tau).
  const h = 1e-5;
  let gmax = 0;
  const psi = [...fit.theta, fit.beta];
  for (let i = 0; i <= t.N; i++) {
    const up = [...psi];
    const dn = [...psi];
    up[i] += h;
    dn[i] -= h;
    const fu = objective(t, cfg, up.slice(0, t.N), up[t.N], fit.gamma, fit.tau);
    const fd = objective(t, cfg, dn.slice(0, t.N), dn[t.N], fit.gamma, fit.tau);
    gmax = Math.max(gmax, Math.abs((fu - fd) / (2 * h)));
  }
  check(gmax < 1e-5, `grad_psi ~ 0 (max ${gmax.toExponential(2)})`);
  let kkt = 0;
  for (let j = 0; j < t.J; j++) {
    const f = (g: number, tt: number) => judgeLL(t, cfg, j, fit.theta, fit.beta, g, tt) + judgePrior(cfg, g, tt);
    const gt = (f(fit.gamma[j], fit.tau[j] + h) - f(fit.gamma[j], fit.tau[j] - h)) / (2 * h);
    kkt = Math.max(kkt, Math.abs(gt));
    const g = fit.gamma[j];
    const gg = (f(Math.min(g + h, 1), fit.tau[j]) - f(Math.max(g - h, 0), fit.tau[j])) / (Math.min(g + h, 1) - Math.max(g - h, 0));
    if (g > 1e-6 && g < 1 - 1e-6) kkt = Math.max(kkt, Math.abs(gg));
    else if (g <= 1e-6) check(gg <= 1e-6, `judge ${j} gamma=0 needs g<=0 (got ${gg})`);
    else check(gg >= -1e-6, `judge ${j} gamma=1 needs g>=0 (got ${gg})`);
  }
  check(kkt < 1e-5, `judge KKT ~ 0 (max ${kkt.toExponential(2)})`);
  const corr = (() => {
    const a = fit.theta;
    const b = t.truth;
    const ma = a.reduce((s, v) => s + v, 0) / a.length;
    const mb = b.reduce((s, v) => s + v, 0) / b.length;
    let sab = 0;
    let saa = 0;
    let sbb = 0;
    for (let i = 0; i < a.length; i++) {
      sab += (a[i] - ma) * (b[i] - mb);
      saa += (a[i] - ma) ** 2;
      sbb += (b[i] - mb) ** 2;
    }
    return sab / Math.sqrt(saa * sbb);
  })();
  check(corr > 0.8, `theta correlates with truth (${corr.toFixed(3)})`);
  check(fit.gamma[3] < 0.3, `inverted judge downweighted (gamma=${fit.gamma[3].toFixed(3)})`);
  console.log(`  iters=${fit.iters} beta0=${fit.beta.toFixed(4)} corr=${corr.toFixed(3)} gamma[3]=${fit.gamma[3].toFixed(3)} ${fit.ms.toFixed(1)}ms`);

  /**
   * Monotonic outer ascent:
   * Verifies that capping `max_outer_iters` from 1 to 5 produces a non-decreasing
   * joint MAP objective at every alternating Newton iteration.
   */
  {
    let prevLp = -Infinity;
    for (let it = 1; it <= 5; it++) {
      const mc = trackConfig().p;
      dv().setInt32(mc + 100, it, true);
      const fm = runFit(t, false, mc);
      check(fm.st === 0 && fm.logpost >= prevLp - 1e-11, `monotonic outer ascent iter ${it} (${fm.logpost} >= ${prevLp})`);
      prevLp = fm.logpost;
    }
  }

  /**
   * Phase 1 snapshot reliability guard:
   * Tests `is_phase1_snapshot = true` on a judge (`j = 0`) with 4 inverted
   * comparisons (< `c_min_obs = 6`). Confirms `gamma[0]` remains fixed at 1.0
   * while `tau[0]` still updates via 1D Newton, and that disabling the snapshot
   * flag allows `gamma[0]` to drop below 0.7.
   */
  resetHeap();
  const t1 = makeTrack(14, 10, 10, 7, { podium: false, inverted: [0] });
  let j0kept = 0;
  t1.comps = t1.comps.filter((c) => c.j !== 0 || j0kept++ < 4);
  const f1 = runFit(t1, true);
  check(f1.st === 0, `phase1 status ${f1.st}`);
  check(f1.gamma[0] === 1, `phase1 guard holds gamma=1 (got ${f1.gamma[0]})`);
  check(Math.abs(f1.tau[0] - 1.2) > 1e-4, `phase1 guard still updates tau via 1D Newton (tau=${f1.tau[0]})`);
  const f1b = runFit(t1, false);
  check(f1b.gamma[0] < 0.7, `without guard gamma moves down (got ${f1b.gamma[0]})`);

  /**
   * Numerical stability under extreme parameters:
   * Uses weak regularization (`lambda = 1e-4`, allowing large `|theta|`) and a
   * small-`tau` Gamma prior (`tau_0 = 1e-4`) to verify cancellation-free
   * ordered logistic log-likelihood and softplus evaluation remain finite.
   */
  resetHeap();
  const tExt = makeTrack(8, 4, 8, 13);
  const cExt = trackConfig().p;
  dv().setFloat64(cExt + 0, 1e-4, true);
  dv().setFloat64(cExt + 32, 1.01, true);
  dv().setFloat64(cExt + 40, 100.0, true);
  const fExt = runFit(tExt, false, cExt);
  check(fExt.st === 0 && Number.isFinite(fExt.logpost) && fExt.tau.every((v) => v > 1e-9 && Number.isFinite(v)), `extreme small-tau fit stays finite (st=${fExt.st}, min_tau=${Math.min(...fExt.tau)})`);

  /**
   * Boundary cases for track fitting:
   * - `N = 0`: succeeds with judges defaulting to prior mode `(gamma = 1, tau = 1.2)`.
   * - Podium-only data (no comparisons): Plackett-Luce orders visited projects
   *   according to the podium while unobserved projects remain at prior mean 0.
   * - `J = 0`: succeeds cleanly with no judges.
   */
  resetHeap();
  const empty: Track = { N: 0, J: 2, comps: [], visited: [[], []], podium: [[], []], truth: [] };
  const fe = runFit(empty, false);
  check(fe.st === 0 && fe.gamma[0] === 1 && Math.abs(fe.tau[0] - 1.2) < 1e-15, `N=0 fit (st ${fe.st})`);
  const nocomp: Track = { N: 5, J: 1, comps: [], visited: [[0, 1, 2]], podium: [[2, 0]], truth: [] };
  const fn = runFit(nocomp, false);
  check(fn.st === 0 && fn.theta[2] > fn.theta[0] && fn.theta[0] > fn.theta[1], `podium-only fit orders projects (st ${fn.st})`);
  check(Math.abs(fn.theta[3]) < 1e-12, "unobserved project stays at prior mean");
  const nojudge: Track = { N: 3, J: 0, comps: [], visited: [], podium: [], truth: [] };
  check(runFit(nojudge, false).st === 0, "J=0 fit");

  /**
   * Input validation and scratch error paths for `track_fit()`:
   * Verifies rejection of disallowed comparison rating `0`, podium project outside
   * `V_j`, duplicate visited project, undersized scratch (`STATUS_ERR_SCRATCH_TOO_SMALL = 3`),
   * misaligned scratch (`STATUS_ERR_SCRATCH_MISALIGNED = 4`), null scratch
   * (`STATUS_ERR_INVALID_ARG = 1`), and invalid config (`a_tau <= 1`, `STATUS_ERR_INVALID_CONFIG = 2`).
   */
  resetHeap();
  const bad = makeTrack(6, 2, 4, 1);
  bad.comps[0].r = 0;
  check(runFit(bad, false).st === 1, "rating 0 rejected");
  const bad2 = makeTrack(6, 2, 4, 1);
  bad2.podium[0] = [bad2.visited[1].find((p) => !bad2.visited[0].includes(p)) ?? 5];
  check(runFit(bad2, false).st === 1, "podium outside V_j rejected");
  const bad3 = makeTrack(6, 2, 4, 1);
  bad3.visited[0] = [0, 0];
  bad3.podium[0] = [];
  check(runFit(bad3, false).st === 1, "duplicate visited rejected");
  const ok = makeTrack(6, 2, 4, 1);
  const data = writeTrack(ok);
  const cfg2 = trackConfig().p;
  const res = alloc(40);
  const d = dv();
  d.setUint32(res, alloc(48), true);
  d.setUint32(res + 4, alloc(16), true);
  d.setUint32(res + 8, alloc(16), true);
  const sb = scratchBytes(E.track_fit_scratch_bytes(6, 2, ok.comps.length));
  const scr = alloc(sb + 8);
  check(E.track_fit(data, cfg2, 0, res, scr, sb - 1) === 3, "scratch too small");
  check(E.track_fit(data, cfg2, 0, res, scr + 4, sb) === 4, "scratch misaligned");
  check(E.track_fit(data, cfg2, 0, res, 0, sb) === 1, "null scratch");
  dv().setFloat64(cfg2 + 32, 1.0, true);
  check(E.track_fit(data, cfg2, 0, res, scr, sb) === 2, "invalid config");
}

/**
 * Calibrated Uncertainty (`phi` Variance Inflation) and Shortlist Selection verification:
 * Computes a literal dense JS reference of per-judge scores `g_j` and negative
 * Hessians `H_j` via finite differences, forms `M_j = L^{-1} H_j L^{-T}` and
 * `D = sum_j M_j`, and verifies:
 * 1. `phi_num`, `phi_den`, and clamped `phi` match the dense reference.
 * 2. Tempered Laplace covariance `Sigma` matches `(H_data / phi + Lambda)^{-1}[0:N, 0:N]`.
 * 3. Monte Carlo Top-3 probabilities satisfy `sum q_p = 3`, `order` is sorted by
 *    descending `q`, shortlist size is in `[4, 5]`, `capture` matches the mean Top-3
 *    capture, and a 5th finalist is only added when Top-4 capture < 0.95.
 */
console.log("Algorithm 2: uncertainty & shortlist");
{
  resetHeap();
  const t = makeTrack(16, 9, 9, 99);
  const fit = runFit(t, false);
  check(fit.st === 0, `fit status ${fit.st}`);
  const cfg = readTrackCfg(fit.cfg);
  const N = t.N;
  const P = N + 1;

  // Dense finite-difference reference for per-judge scores g_j and negative Hessians H_j.
  const hgrad = 1e-5;
  const hh = 1e-3;
  const gJ: number[][] = [];
  const HJ: number[][][] = [];
  const psi0 = [...fit.theta, fit.beta];
  for (let j = 0; j < t.J; j++) {
    const f = (ps: number[]) => judgeLL(t, cfg, j, ps.slice(0, N), ps[N], fit.gamma[j], fit.tau[j]);
    const g = new Array(P).fill(0);
    const H = Array.from({ length: P }, () => new Array(P).fill(0));
    for (let a = 0; a < P; a++) {
      const u = [...psi0];
      const dn = [...psi0];
      u[a] += hgrad;
      dn[a] -= hgrad;
      g[a] = (f(u) - f(dn)) / (2 * hgrad);
      for (let b = 0; b <= a; b++) {
        const pp = [...psi0];
        const pm = [...psi0];
        const mp = [...psi0];
        const mm = [...psi0];
        pp[a] += hh; pp[b] += hh;
        pm[a] += hh; pm[b] -= hh;
        mp[a] -= hh; mp[b] += hh;
        mm[a] -= hh; mm[b] -= hh;
        const v = -(f(pp) - f(pm) - f(mp) + f(mm)) / (4 * hh * hh);
        H[a][b] = v;
        H[b][a] = v;
      }
    }
    gJ.push(g);
    HJ.push(H);
  }
  const lam = (i: number) => (i === N ? cfg.lambda_beta : cfg.lambda);
  const Hdata = Array.from({ length: P }, (_, a) => Array.from({ length: P }, (_, b) => HJ.reduce((s, H) => s + H[a][b], 0)));
  const Hfull = Hdata.map((row, a) => row.map((v, b) => v + (a === b ? lam(a) : 0)));
  const Linv = inverse(cholesky(Hfull));
  const Ms = HJ.map((H) => matmul(matmul(Linv, H), transpose(Linv)));
  const D = Ms.reduce((acc, M) => acc.map((row, a) => row.map((v, b) => v + M[a][b])));
  const twoIminusD = D.map((row, a) => row.map((v, b) => (a === b ? 2 : 0) - v));
  let num = 0;
  let den = 0;
  for (let j = 0; j < t.J; j++) {
    const lg = Linv.map((row) => row.reduce((s, v, k) => s + v * gJ[j][k], 0));
    num += lg.reduce((s, v) => s + v * v, 0);
    den += trace(Ms[j]) - trace(matmul(matmul(Ms[j], twoIminusD), Ms[j]));
  }
  const phiRef = den > 1e-12 && num > 0 ? Math.min(Math.max(num / den, 1), 2.5) : 1;

  const u = runUnc(t, fit, true, 12345n);
  check(u.st === 0, `status ${u.st}`);
  close(u.num, num, 2e-4, "phi numerator");
  close(u.den, den, 2e-4, "phi denominator");
  close(u.phi, phiRef, 2e-4, "phi");
  const Htemp = Hdata.map((row, a) => row.map((v, b) => v / u.phi + (a === b ? lam(a) : 0)));
  const Sref = inverse(Htemp);
  let serr = 0;
  for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) serr = Math.max(serr, Math.abs(u.sigma[a * N + b] - Sref[a][b]));
  check(serr < 1e-5, `Sigma matches dense inverse (max abs err ${serr.toExponential(2)})`);
  const qsum = u.q.reduce((s, v) => s + v, 0);
  close(qsum, 3, 1e-12, "sum q = K_top");
  check(u.size >= 4 && u.size <= 5, `shortlist size ${u.size}`);
  for (let i = 1; i < N; i++) check(u.q[u.order[i - 1]] >= u.q[u.order[i]], "order sorted by q");
  const capRef = u.order.slice(0, u.size).reduce((s, p) => s + u.q[p], 0) / 3;
  close(u.capture, capRef, 1e-12, "capture");
  if (u.size === 5) check(u.order.slice(0, 4).reduce((s, p) => s + u.q[p], 0) / 3 < 0.95, "5th added only if cap(4) < 0.95");
  console.log(`  phi=${u.phi.toFixed(4)} (num=${u.num.toFixed(4)} den=${u.den.toFixed(4)}) shortlist=${u.size} capture=${u.capture.toFixed(4)} ${u.ms.toFixed(1)}ms`);

  /**
   * Monte Carlo PRNG determinism and sampling consistency:
   * Verifies that identical seeds produce bitwise-identical `q`, while distinct
   * seeds produce different draws that still agree within Monte Carlo error.
   */
  const u2 = runUnc(t, fit, true, 12345n);
  check(u2.q.every((v, i) => v === u.q[i]), "deterministic for equal seed");
  const u3 = runUnc(t, fit, true, 999n);
  check(u3.q.some((v, i) => v !== u.q[i]), "seed changes draws");
  check(u3.q.every((v, i) => Math.abs(v - u.q[i]) < 0.06), "different seeds agree within MC error");

  /**
   * Untempered Laplace mode (`compute_phi = false`):
   * Verifies that skipping variance inflation sets `phi = 1`, `phi_num = 0`,
   * and returns the untempered inverse Hessian `H^{-1}` (used for Phase 1 snapshots).
   */
  const u0 = runUnc(t, fit, false, 1n);
  check(u0.st === 0 && u0.phi === 1 && u0.num === 0, "compute_phi=false gives phi=1");
  const S0 = inverse(Hfull);
  let s0err = 0;
  for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) s0err = Math.max(s0err, Math.abs(u0.sigma[a * N + b] - S0[a][b]));
  check(s0err < 1e-5, `Sigma(phi=1) matches (max abs err ${s0err.toExponential(2)})`);

  /**
   * Judge-clustered variance inflation under persistent taste offsets:
   * Synthesizes judges with strong persistent per-project taste offsets shared
   * across repeated comparisons and podiums to test both the interior regime
   * (`1 < phi < phi_max`) and the upper clamp (`phi == phi_max = 2.5`), verifying
   * `phi_num`, `phi_den`, `phi`, and tempered `Sigma` against the dense reference.
   */
  for (const [label, tasteSd, expectRange] of [
    ["unclamped 1 < phi < phi_max", 2.0, "mid"],
    ["upper clamped phi == phi_max", 5.0, "cap"],
  ] as const) {
    resetHeap();
    const rr = mulberry32(expectRange === "mid" ? 501 : 777);
    const Nc = 10, Jc = 12;
    const tr = Array.from({ length: Nc }, () => gauss(rr) * 0.5);
    const compsC: Track["comps"] = [];
    const visC: number[][] = [];
    const podC: number[][] = [];
    for (let j = 0; j < Jc; j++) {
      const v = Array.from({ length: Nc }, (_, i) => i).sort(() => rr() - 0.5);
      visC.push(v);
      const taste = Array.from({ length: Nc }, () => gauss(rr) * tasteSd);
      for (let rep = 0; rep < 2; rep++) {
        for (let i = 1; i < v.length; i++) {
          const a = v[i], b = v[i - 1];
          const x = (tr[a] + taste[a]) - (tr[b] + taste[b]);
          const rval = x > 1.0 ? 2 : x > 0 ? 1 : x > -1.0 ? -1 : -2;
          compsC.push({ j, a, b, r: rval });
        }
      }
      const ord = [...v].sort((a, b) => (tr[b] + taste[b]) - (tr[a] + taste[a]));
      podC.push(ord.slice(0, 4));
    }
    const tc: Track = { N: Nc, J: Jc, comps: compsC, visited: visC, podium: podC, truth: tr };
    const fc = runFit(tc, false);
    check(fc.st === 0, `${label}: fit ok`);
    const cfgC = readTrackCfg(fc.cfg);
    const uc = runUnc(tc, fc, true, 42n);
    check(uc.st === 0, `${label}: unc ok`);
    const rawRatio = uc.num / uc.den;
    if (expectRange === "mid") {
      check(uc.phi > 1.05 && uc.phi < 2.45, `${label}: got phi=${uc.phi.toFixed(4)} (raw=${rawRatio.toFixed(4)})`);
    } else {
      check(rawRatio > 2.5 && uc.phi === 2.5, `${label}: got phi=${uc.phi.toFixed(4)} (raw=${rawRatio.toFixed(4)})`);
    }
    const Pc = Nc + 1;
    const psiC = [...fc.theta, fc.beta];
    const gJc: number[][] = [];
    const HJc: number[][][] = [];
    for (let j = 0; j < Jc; j++) {
      const f = (ps: number[]) => judgeLL(tc, cfgC, j, ps.slice(0, Nc), ps[Nc], fc.gamma[j], fc.tau[j]);
      const g = new Array(Pc).fill(0);
      const H = Array.from({ length: Pc }, () => new Array(Pc).fill(0));
      for (let a = 0; a < Pc; a++) {
        const up = [...psiC], dn = [...psiC];
        up[a] += 1e-5; dn[a] -= 1e-5;
        g[a] = (f(up) - f(dn)) / 2e-5;
        for (let b = 0; b <= a; b++) {
          const pp = [...psiC], pm = [...psiC], mp = [...psiC], mm = [...psiC];
          pp[a] += 1e-3; pp[b] += 1e-3; pm[a] += 1e-3; pm[b] -= 1e-3;
          mp[a] -= 1e-3; mp[b] += 1e-3; mm[a] -= 1e-3; mm[b] -= 1e-3;
          const val = -(f(pp) - f(pm) - f(mp) + f(mm)) / 4e-6;
          H[a][b] = val; H[b][a] = val;
        }
      }
      gJc.push(g); HJc.push(H);
    }
    const lamC = (i: number) => (i === Nc ? cfgC.lambda_beta : cfgC.lambda);
    const HdC = Array.from({ length: Pc }, (_, a) => Array.from({ length: Pc }, (_, b) => HJc.reduce((s, H) => s + H[a][b], 0)));
    const HfC = HdC.map((row, a) => row.map((v, b) => v + (a === b ? lamC(a) : 0)));
    const LiC = inverse(cholesky(HfC));
    const MsC = HJc.map((H) => matmul(matmul(LiC, H), transpose(LiC)));
    const DC = MsC.reduce((acc, M) => acc.map((row, a) => row.map((v, b) => v + M[a][b])));
    const t2C = DC.map((row, a) => row.map((v, b) => (a === b ? 2 : 0) - v));
    let numC = 0, denC = 0;
    for (let j = 0; j < Jc; j++) {
      const lg = LiC.map((row) => row.reduce((s, v, k) => s + v * gJc[j][k], 0));
      numC += lg.reduce((s, v) => s + v * v, 0);
      denC += trace(MsC[j]) - trace(matmul(matmul(MsC[j], t2C), MsC[j]));
    }
    const phiC = Math.min(Math.max(numC / denC, 1), 2.5);
    close(uc.num, numC, 5e-4, `${label}: phi_num`);
    close(uc.den, denC, 5e-4, `${label}: phi_den`);
    close(uc.phi, phiC, 5e-4, `${label}: phi`);
    const HtC = HdC.map((row, a) => row.map((v, b) => v / uc.phi + (a === b ? lamC(a) : 0)));
    const SrC = inverse(HtC);
    let ser = 0;
    for (let a = 0; a < Nc; a++) for (let b = 0; b < Nc; b++) ser = Math.max(ser, Math.abs(uc.sigma[a * Nc + b] - SrC[a][b]));
    check(ser < 1e-4, `${label}: tempered Sigma matches (max err ${ser.toExponential(2)})`);
    console.log(`  ${label}: phi=${uc.phi.toFixed(4)} (raw=${rawRatio.toFixed(4)})`);
  }

  /**
   * Input validation and scratch error paths for `track_uncertainty()`:
   * Verifies rejection of undersized/misaligned/null scratch buffers, invalid
   * `phi_max < 1`, and out-of-range fitted reliability `gamma > 1`.
   */
  resetHeap();
  const tErr = makeTrack(6, 3, 4, 17);
  const fErr = runFit(tErr, false);
  const ucErr = uncConfig();
  const sbU = scratchBytes(E.track_uncertainty_scratch_bytes(6, 3, tErr.comps.length));
  const scrU = alloc(sbU + 8);
  const resU = alloc(48);
  dv().setUint32(resU, alloc(8 * 36), true);
  dv().setUint32(resU + 4, alloc(8 * 6), true);
  dv().setUint32(resU + 8, alloc(4 * 6), true);
  check(E.track_uncertainty(fErr.data, fErr.cfg, ucErr, fErr.res, 1, 1n, resU, scrU, sbU - 1) === 3, "unc scratch too small");
  check(E.track_uncertainty(fErr.data, fErr.cfg, ucErr, fErr.res, 1, 1n, resU, scrU + 4, sbU) === 4, "unc scratch misaligned");
  check(E.track_uncertainty(fErr.data, fErr.cfg, ucErr, fErr.res, 1, 1n, resU, 0, sbU) === 1, "unc null scratch");
  dv().setFloat64(ucErr + 0, 0.5, true);
  check(E.track_uncertainty(fErr.data, fErr.cfg, ucErr, fErr.res, 1, 1n, resU, scrU, sbU) === 2, "unc invalid phi_max");
  dv().setFloat64(ucErr + 0, 2.5, true);
  const badGam = dv().getUint32(fErr.res + 4, true);
  const origGam = dv().getFloat64(badGam, true);
  dv().setFloat64(badGam, 1.5, true);
  check(E.track_uncertainty(fErr.data, fErr.cfg, ucErr, fErr.res, 1, 1n, resU, scrU, sbU) === 1, "unc invalid gamma > 1");
  dv().setFloat64(badGam, origGam, true);

  /**
   * Small and empty room edge cases for shortlist selection:
   * - `N = 3 <= K_top`: all projects have `q = 1`, `capture = 1`, shortlist size
   *   caps at `N = 3`, and tied `q` breaks by descending `theta`.
   * - `N = 0`: succeeds with `shortlist_size = 0`.
   */
  resetHeap();
  const tiny = makeTrack(3, 3, 3, 5);
  const ft = runFit(tiny, false);
  const ut = runUnc(tiny, ft, true, 7n);
  check(ut.st === 0 && ut.size === 3 && ut.q.every((v) => v === 1) && ut.capture === 1, `N=3 room (st ${ut.st}, size ${ut.size})`);
  check(ft.theta[ut.order[0]] >= ft.theta[ut.order[1]] && ft.theta[ut.order[1]] >= ft.theta[ut.order[2]], "tied q breaks by descending theta");
  const emptyT: Track = { N: 0, J: 1, comps: [], visited: [[]], podium: [[]], truth: [] };
  const fe = runFit(emptyT, false);
  const ue = runUnc(emptyT, fe, true, 7n);
  check(ue.st === 0 && ue.size === 0, `N=0 uncertainty (st ${ue.st})`);
}

/**
 * Large-room scale and timing check (`N = 100, J = 36, 14 visits/judge`):
 * Confirms both Track Ranking (Alternating Exact Newton) and Calibrated
 * Uncertainty / Shortlist Selection succeed at full HackKU room scale and
 * reports runtime, scratch footprint, and true Top-3 shortlist capture.
 */
console.log("Scale: N=100, J=36, 14 visits/judge");
{
  resetHeap();
  const t = makeTrack(100, 36, 14, 2026, { inverted: [5] });
  const fit = runFit(t, false);
  check(fit.st === 0, `fit status ${fit.st}`);
  const u = runUnc(t, fit, true, 2026n);
  check(u.st === 0, `uncertainty status ${u.st}`);
  const topTrue = [...t.truth.keys()].sort((a, b) => t.truth[b] - t.truth[a]).slice(0, 3);
  const caught = topTrue.filter((p) => u.order.slice(0, u.size).includes(p)).length;
  console.log(
    `  fit ${fit.ms.toFixed(1)}ms (${fit.iters} outer, converged=${fit.converged}), uncertainty ${u.ms.toFixed(1)}ms, phi=${u.phi.toFixed(3)}, shortlist=${u.size}, capture=${u.capture.toFixed(3)}, true top-3 caught=${caught}/3`,
  );
  console.log(`  scratch: fit ${fit.sb} B, uncertainty ${u.sb} B`);
}

/**
 * Room-Pooled Challenge BLUP Scoring verification:
 * Synthesizes a 30-project, 10-judge, 4-challenge room with judge leniency, an
 * unvisited entrant `(c = 3, p = 29)`, and a forced disqualification flag
 * (two distinct judges rating `Integration = 0`, plus a duplicate rating from
 * one of those judges). Verifies:
 * 1. `(mu, u, v)` matches an independent dense JS solve of `(A^T A + P) x = A^T y`.
 * 2. Unvisited entrants receive `v = 0` and `obs_count = 0`.
 * 3. Per-challenge ranking order, 1-based ranks, `mean_execution`, and
 *    size-adaptive advancement (`>= 25` total entrants -> 3, else 2, capped by
 *    room entrant count).
 * 4. Disqualification flag counts distinct judges giving `Integration == 0`
 *    (ignoring duplicate zero ratings from the same judge) and flags at `>= 2`.
 */
console.log("Algorithm 4: challenge BLUP");
{
  resetHeap();
  const r = mulberry32(31337);
  const N = 30;
  const J = 10;
  const C = 4;
  const entrants: { c: number; p: number }[] = [];
  for (let c = 0; c < C; c++) for (let p = 0; p < N; p++) if (r() < 0.3) entrants.push({ c, p });
  entrants.push({ c: 3, p: 29 });
  const uniq = new Map(entrants.map((e) => [`${e.c}:${e.p}`, e]));
  const ents = [...uniq.values()];
  const lenient = Array.from({ length: J }, () => gauss(r) * 0.8);
  const obs: { j: number; c: number; p: number; I: number; X: number }[] = [];
  for (const e of ents) {
    if (e.c === 3 && e.p === 29) continue;
    const merit = gauss(r);
    const nj = 1 + Math.floor(r() * 3);
    const js = [...Array(J).keys()].sort(() => r() - 0.5).slice(0, nj);
    for (const j of js) {
      const clip = (v: number) => Math.max(0, Math.min(3, Math.round(v)));
      obs.push({ j, c: e.c, p: e.p, I: clip(1.5 + merit + lenient[j] / 2 + gauss(r) * 0.5), X: clip(1.5 + merit + lenient[j] / 2 + gauss(r) * 0.5) });
    }
  }
  const fe = ents[0];
  obs.push({ j: 0, c: fe.c, p: fe.p, I: 0, X: 1 }, { j: 0, c: fe.c, p: fe.p, I: 0, X: 1 }, { j: 1, c: fe.c, p: fe.p, I: 0, X: 2 });
  const theta = Array.from({ length: N }, () => gauss(r));
  const totals = [10, 30, 24, 25];
  const E_ = ents.length;
  const O = obs.length;

  const cfgP = alloc(48);
  E.blup_config_default(cfgP);
  const dataP = alloc(60);
  const ptrs = [
    i32s(ents.map((e) => e.c)),
    i32s(ents.map((e) => e.p)),
    i32s(obs.map((o) => o.j)),
    i32s(obs.map((o) => o.c)),
    i32s(obs.map((o) => o.p)),
    i32s(obs.map((o) => o.I)),
    i32s(obs.map((o) => o.X)),
    f64s(theta),
    i32s(totals),
  ];
  let d = dv();
  [N, J, C, E_, O, 0].forEach((v, i) => d.setInt32(dataP + 4 * i, v, true));
  ptrs.forEach((q, i) => d.setUint32(dataP + 24 + 4 * i, q, true));
  const outs = [8 * C, 8 * J, 8 * E_, 8 * E_, 4 * E_, 4 * E_, 4 * E_, 4 * E_, 4 * E_, 4 * E_, 4 * (C + 1), 4 * C].map((n) => alloc(n));
  const resP = alloc(56);
  d = dv();
  outs.forEach((q, i) => d.setUint32(resP + 4 * i, q, true));
  const sb = scratchBytes(E.challenge_blup_scratch_bytes(N, J, C, E_, O));
  const scr = allocScratch(sb);
  const t0 = performance.now();
  const st = E.challenge_blup(dataP, cfgP, resP, scr, sb);
  const ms = performance.now() - t0;
  check(st === 0, `status ${st}`);
  const [mu, u, v, mx] = [readF64(outs[0], C), readF64(outs[1], J), readF64(outs[2], E_), readF64(outs[3], E_)];
  const [cnt, zeros, flagged, rank, adv, order] = [4, 5, 6, 7, 8, 9].map((i) => readI32(outs[i], E_));
  const offs = readI32(outs[10], C + 1);
  const advc = readI32(outs[11], C);

  // Dense reference solve of (A^T A + P) x = A^T y over active challenges, all judges, and active entrants.
  const activeC = [...new Set(obs.map((o) => o.c))].sort((a, b) => a - b);
  const entIdx = new Map(ents.map((e, i) => [`${e.c}:${e.p}`, i]));
  const activeE = ents.map((_, i) => i).filter((i) => obs.some((o) => entIdx.get(`${o.c}:${o.p}`) === i));
  const dim = activeC.length + J + activeE.length;
  const A = Array.from({ length: dim }, () => new Array(dim).fill(0));
  const b = new Array(dim).fill(0);
  for (const o of obs) {
    const ids = [activeC.indexOf(o.c), activeC.length + o.j, activeC.length + J + activeE.indexOf(entIdx.get(`${o.c}:${o.p}`)!)];
    for (const x of ids) {
      b[x] += o.I + o.X;
      for (const y of ids) A[x][y] += 1;
    }
  }
  for (let i = 0; i < dim; i++) A[i][i] += i < activeC.length ? 1e-8 : i < activeC.length + J ? 2 : 1;
  const Ainv = inverse(A);
  const x = Ainv.map((row) => row.reduce((s, val, k) => s + val * b[k], 0));
  let err = 0;
  activeC.forEach((c, i) => (err = Math.max(err, Math.abs(mu[c] - x[i]))));
  for (let j = 0; j < J; j++) err = Math.max(err, Math.abs(u[j] - x[activeC.length + j]));
  activeE.forEach((e, i) => (err = Math.max(err, Math.abs(v[e] - x[activeC.length + J + i]))));
  check(err < 1e-7, `BLUP solution matches dense solve (max abs err ${err.toExponential(2)})`);
  const unv = entIdx.get("3:29")!;
  check(v[unv] === 0 && cnt[unv] === 0, "unvisited entrant has v=0, count=0");

  for (let c = 0; c < C; c++) {
    const group = ents.map((_, i) => i).filter((i) => ents[i].c === c);
    const meanX = (i: number) => {
      const os = obs.filter((o) => o.c === ents[i].c && o.p === ents[i].p);
      return os.length ? os.reduce((s, o) => s + o.X, 0) / os.length : 0;
    };
    group.sort((a2, b2) => {
      const va = cnt[a2] > 0 ? 1 : 0;
      const vb = cnt[b2] > 0 ? 1 : 0;
      return vb - va || v[b2] - v[a2] || meanX(b2) - meanX(a2) || theta[ents[b2].p] - theta[ents[a2].p] || ents[a2].p - ents[b2].p;
    });
    const got = order.slice(offs[c], offs[c + 1]);
    check(JSON.stringify(got) === JSON.stringify(group), `challenge ${c} order`);
    const A_c = Math.min(totals[c] >= 25 ? 3 : 2, group.length);
    check(advc[c] === A_c, `challenge ${c} advance count ${advc[c]} vs ${A_c}`);
    group.forEach((e, i) => {
      check(rank[e] === i + 1, "rank");
      check(adv[e] === (i < A_c ? 1 : 0), "advanced flag");
      close(mx[e], meanX(e), 1e-15, "mean execution");
    });
  }
  ents.forEach((e, i) => {
    const zj = new Set(obs.filter((o) => o.c === e.c && o.p === e.p && o.I === 0).map((o) => o.j)).size;
    check(zeros[i] === zj, `distinct zero judges entrant ${i}`);
    check(flagged[i] === (zj >= 2 ? 1 : 0), `flag entrant ${i}`);
  });
  check(flagged[0] === 1 && zeros[0] >= 2, "forced flag present");
  console.log(`  dim=${dim} entrants=${E_} obs=${O} maxerr=${err.toExponential(2)} ${ms.toFixed(1)}ms`);

  /**
   * Input validation, scratch errors, and empty room for `challenge_blup()`:
   * Verifies rejection of an observation targeting a non-entrant, a rubric score
   * exceeding `rubric_max` (`4 > 3`), undersized/misaligned/null scratch buffers,
   * and successful execution on an empty room (`N = J = C = E = O = 0`).
   */
  d = dv();
  const savedC = d.getUint32(dataP + 36, true);
  d.setUint32(dataP + 36, i32s(obs.map(() => 3)), true);
  const st2 = E.challenge_blup(dataP, cfgP, resP, scr, sb);
  check(st2 === 1, `observation of non-entrant rejected (st ${st2})`);
  dv().setUint32(dataP + 36, savedC, true);
  const savedI = dv().getUint32(dataP + 44, true);
  dv().setUint32(dataP + 44, i32s(obs.map(() => 4)), true);
  check(E.challenge_blup(dataP, cfgP, resP, scr, sb) === 1, "rubric > R_max rejected");
  dv().setUint32(dataP + 44, savedI, true);
  const scrPad = alloc(sb + 8);
  check(E.challenge_blup(dataP, cfgP, resP, scrPad, sb - 1) === 3, "blup scratch too small");
  check(E.challenge_blup(dataP, cfgP, resP, scrPad + 4, sb) === 4, "blup scratch misaligned");
  check(E.challenge_blup(dataP, cfgP, resP, 0, sb) === 1, "blup null scratch");

  const emptyData = alloc(60);
  const emptyRes = alloc(56);
  dv().setUint32(emptyRes + 40, alloc(4), true);
  const esb = scratchBytes(E.challenge_blup_scratch_bytes(0, 0, 0, 0, 0));
  if (esb > 0) check(E.challenge_blup(emptyData, cfgP, emptyRes, 0, esb) === 1, `empty room null scratch rejected (esb=${esb})`);
  const escr = esb > 0 ? alloc(esb) : 0;
  check(E.challenge_blup(emptyData, cfgP, emptyRes, escr, esb) === 0, `empty room ok (scratch ${esb})`);

  /**
   * Targeted BLUP tie-breaking cascade and structural edge cases:
   * - Challenge 0 (total = 25 -> advances 3):
   *   `e0` (y=4, meanX=3.0) ties `e1`/`e2` (y=4, meanX=1.0) on BLUP merit `v`
   *   and wins on `mean_execution`; `e2` (`theta=0.9`) beats `e1` (`theta=0.2`);
   *   `e3` (visited, y=0 -> `v < 0`) still ranks ahead of unvisited `e4` (`v = 0`,
   *   `theta = 10.0`).
   * - Challenge 1 (0 observations, 1 entrant, total = 10 -> advances min(2, 1) = 1):
   *   verifies inactive challenge gets `mu = 0` and zero-observation judge gets `u = 0`.
   * - `theta == NULL`: verifies tie-breaking falls back to ascending project index.
   * - Duplicate `(challenge, project)` entrant pair is rejected with `STATUS_ERR_INVALID_ARG`.
   */
  {
    resetHeap();
    const Nt = 5, Jt = 2, Ct = 2;
    const ec = [0, 0, 0, 0, 0, 1];
    const ep = [0, 1, 2, 3, 4, 0];
    const oj = [0, 0, 0, 0];
    const oc = [0, 0, 0, 0];
    const op = [0, 1, 2, 3];
    const oI = [1, 3, 3, 0];
    const oX = [3, 1, 1, 0];
    const thT = [0.0, 0.2, 0.9, 5.0, 10.0];
    const totT = [25, 10];
    const cfgT = alloc(48);
    E.blup_config_default(cfgT);
    const dataT = alloc(60);
    const pT = [i32s(ec), i32s(ep), i32s(oj), i32s(oc), i32s(op), i32s(oI), i32s(oX), f64s(thT), i32s(totT)];
    let dt = dv();
    [Nt, Jt, Ct, ec.length, oj.length, 0].forEach((val, i) => dt.setInt32(dataT + 4 * i, val, true));
    pT.forEach((q, i) => dt.setUint32(dataT + 24 + 4 * i, q, true));
    const outsT = [8 * Ct, 8 * Jt, 8 * ec.length, 8 * ec.length, 4 * ec.length, 4 * ec.length, 4 * ec.length, 4 * ec.length, 4 * ec.length, 4 * ec.length, 4 * (Ct + 1), 4 * Ct].map((n) => alloc(n));
    const resT = alloc(56);
    dt = dv();
    outsT.forEach((q, i) => dt.setUint32(resT + 4 * i, q, true));
    const sbT = scratchBytes(E.challenge_blup_scratch_bytes(Nt, Jt, Ct, ec.length, oj.length));
    const scrT = alloc(sbT);
    check(E.challenge_blup(dataT, cfgT, resT, scrT, sbT) === 0, "tie-break BLUP ok");
    const muT = readF64(outsT[0], Ct);
    const uT = readF64(outsT[1], Jt);
    const vT = readF64(outsT[2], ec.length);
    const ordT = readI32(outsT[9], ec.length);
    const offT = readI32(outsT[10], Ct + 1);
    const advCT = readI32(outsT[11], Ct);
    check(muT[1] === 0, "inactive challenge mu == 0");
    check(uT[1] === 0, "zero-obs judge u == 0");
    check(vT[3] < 0 && vT[4] === 0, `visited low score has negative v (${vT[3].toFixed(3)}) while unvisited is 0`);
    check(dv().getInt32(resT + 48, true) === 1, "n_active_challenges == 1");
    check(dv().getInt32(resT + 52, true) === 4, "n_active_entrants == 4");
    const c0ord = ordT.slice(offT[0], offT[1]);
    check(JSON.stringify(c0ord) === JSON.stringify([0, 2, 1, 3, 4]), `challenge 0 tie-break order ${JSON.stringify(c0ord)}`);
    check(advCT[0] === 3 && advCT[1] === 1, `advance counts [${advCT}] == [3, 1]`);

    dv().setUint32(dataT + 52, 0, true);
    check(E.challenge_blup(dataT, cfgT, resT, scrT, sbT) === 0, "BLUP with null theta ok");
    const c0null = readI32(outsT[9], ec.length).slice(offT[0], offT[1]);
    check(JSON.stringify(c0null) === JSON.stringify([0, 1, 2, 3, 4]), `null theta falls back to project asc ${JSON.stringify(c0null)}`);

    const dupC = i32s([0, 0, 0, 0, 0, 0]);
    const dupP = i32s([0, 1, 2, 3, 4, 0]);
    dv().setUint32(dataT + 24, dupC, true);
    dv().setUint32(dataT + 28, dupP, true);
    check(E.challenge_blup(dataT, cfgT, resT, scrT, sbT) === 1, "duplicate (c,p) entrant rejected");
  }
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);
