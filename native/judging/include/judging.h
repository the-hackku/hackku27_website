/*
 * judging.h — HackKU judging statistics core (freestanding C23 → wasm32).
 *
 * Implements, per judging room:
 *   - Algorithm 1: Track ranking (ordered logistic + Plackett-Luce joint MAP,
 *                  alternating exact Newton)                -> judging_track_fit
 *   - Algorithm 2: Calibrated uncertainty, Monte Carlo Top-K probabilities and
 *                  adaptive finalist shortlist              -> judging_track_uncertainty
 *   - Algorithm 4: Room-pooled challenge BLUP, ranking, advancement and
 *                  integrity flags                          -> judging_challenge_blup
 *
 * Mathematical source of truth: judging_mathematical_specification.md.
 * Tuned defaults: docs/judging.md.
 *
 * ============================================================================
 * ABI CONVENTIONS (read this before marshalling from JavaScript)
 * ============================================================================
 *  - Target is wasm32: pointers and size_t are 4 bytes, int32_t is 4 bytes,
 *    double is 8 bytes (8-byte aligned inside structs), bool is passed as i32
 *    (0 = false, non-zero = true), uint64_t is passed as i64 (BigInt in JS).
 *  - Every struct is passed BY POINTER. Struct layouts below list the exact byte
 *    offset of each field on wasm32; they are verified with static_assert at
 *    compile time, and judging_struct_size() exposes sizeof() at run time.
 *    No struct contains implicit padding (explicit `reserved` fields are used).
 *  - All arrays are flat, contiguous, and TypedArray-friendly:
 *      int32 arrays   -> Int32Array views   (4-byte aligned)
 *      double arrays  -> Float64Array views (8-byte aligned)
 *    Matrices are dense ROW-MAJOR: element (r, c) of an R x C matrix is at
 *    index r * C + c.
 *  - Variable-length per-judge lists use CSR layout: an `offsets` array of
 *    length J + 1 with offsets[0] == 0 and offsets[j] <= offsets[j + 1]; the
 *    items of judge j are items[offsets[j] .. offsets[j + 1]).
 *  - All indices are 0-based: projects in [0, N), judges in [0, J),
 *    challenges in [0, C), entrants in [0, E).
 *  - A pointer to an array of length 0 may be NULL.
 *
 * MEMORY CONTRACT
 *  - The library never allocates and has no mutable global state; every entry
 *    point is pure and re-entrant. The module exports its linear `memory`, and
 *    judging_heap_base() returns the first free byte after static data, so the
 *    host can bump-allocate inputs/outputs/scratch there (growing `memory` as
 *    needed).
 *  - Each solver takes a caller-provided scratch buffer. Query its size with the
 *    matching *_scratch_bytes() function; the returned size already includes the
 *    8-byte alignment padding between internal slices. The scratch pointer MUST
 *    be 8-byte aligned (JUDGING_ERR_SCRATCH_MISALIGNED otherwise). Scratch may be
 *    NULL only when the required size is 0. Scratch contents are clobbered.
 *  - *_scratch_bytes() returns SIZE_MAX (0xFFFFFFFF on wasm32) if the dimensions
 *    are negative or the size computation would overflow.
 *  - Output arrays must not alias input arrays or the scratch buffer. On any
 *    non-OK status the contents of outputs are unspecified.
 */
#ifndef HACKKU_JUDGING_H
#define HACKKU_JUDGING_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#if defined(__wasm__)
#define JUDGING_EXPORT(name) __attribute__((export_name(name), visibility("default")))
#else
#define JUDGING_EXPORT(name) __attribute__((visibility("default")))
#endif

/** Version of the binary interface described in this header. */
#define JUDGING_ABI_VERSION 1

/* ============================================================================
 * Status codes (every solver returns one of these as int32_t)
 * ========================================================================== */
enum judging_status : int32_t {
  JUDGING_OK = 0,
  /** A required pointer is NULL, a dimension is negative, an index is out of
   *  range, a rating/rubric value is not allowed, or an estimate is invalid. */
  JUDGING_ERR_INVALID_ARG = 1,
  /** A configuration value is outside its mathematical domain. */
  JUDGING_ERR_INVALID_CONFIG = 2,
  /** scratch_bytes is smaller than the matching *_scratch_bytes() value. */
  JUDGING_ERR_SCRATCH_TOO_SMALL = 3,
  /** The scratch pointer is not 8-byte aligned. */
  JUDGING_ERR_SCRATCH_MISALIGNED = 4,
  /** A matrix that must be SPD failed Cholesky factorization. */
  JUDGING_ERR_CHOLESKY_FAILED = 5,
  /** A NaN/Inf appeared during computation. */
  JUDGING_ERR_NUMERICAL = 6,
  /** Dimensions are too large for the 32-bit address space. */
  JUDGING_ERR_SIZE_OVERFLOW = 7,
};

/* ============================================================================
 * Shared track data (Algorithms 1 and 2)
 * ========================================================================== */

/**
 * Observations for ONE judging room.
 *
 * Comparisons (Phase 1), K = n_comparisons records, parallel arrays:
 *   comp_judge[k]  judge j in [0, J)
 *   comp_a[k]      current project a in [0, N)
 *   comp_b[k]      previous project b in [0, N), b != a
 *   comp_rating[k] r in {-2, -1, +1, +2} ("a vs. b": +2 = a much better)
 *   The model uses d_k = theta_a - theta_b + beta0.
 *
 * Visited sets V_j (CSR): visited_offsets[J + 1], visited_items[...].
 *   Distinct projects in [0, N) that judge j completed. Only used as the
 *   Plackett-Luce risk set, so it may be empty for judges without a podium.
 *
 * Podiums pi_j (CSR): podium_offsets[J + 1], podium_items[...].
 *   Best first, distinct, every item must belong to V_j, and m_j <= |V_j|.
 *   m_j = 0 means "no podium" (ell_pod,j == 0).
 *
 * wasm32 layout (size 48, align 4):
 *    0 int32_t n_projects        (N >= 0)
 *    4 int32_t n_judges          (J >= 0)
 *    8 int32_t n_comparisons     (K >= 0)
 *   12 int32_t reserved          (set to 0)
 *   16 const int32_t *comp_judge       [K]
 *   20 const int32_t *comp_a           [K]
 *   24 const int32_t *comp_b           [K]
 *   28 const int32_t *comp_rating      [K]
 *   32 const int32_t *visited_offsets  [J + 1]
 *   36 const int32_t *visited_items    [visited_offsets[J]]
 *   40 const int32_t *podium_offsets   [J + 1]
 *   44 const int32_t *podium_items     [podium_offsets[J]]
 */
typedef struct judging_track_data {
  int32_t n_projects;
  int32_t n_judges;
  int32_t n_comparisons;
  int32_t reserved;
  const int32_t *comp_judge;
  const int32_t *comp_a;
  const int32_t *comp_b;
  const int32_t *comp_rating;
  const int32_t *visited_offsets;
  const int32_t *visited_items;
  const int32_t *podium_offsets;
  const int32_t *podium_items;
} judging_track_data;

/* ============================================================================
 * Algorithm 1 — Track ranking (alternating exact Newton)
 * ========================================================================== */

/**
 * Hyperparameters for the track model (judging_track_config_default() fills
 * the tuned values from docs/judging.md).
 *
 * wasm32 layout (size 112, align 8):
 *    0 double  lambda           prior precision on theta (> 0)              [0.30]
 *    8 double  lambda_beta      prior precision on beta0 (> 0)              [1.0]
 *   16 double  podium_weight    Plackett-Luce weight w (>= 0)               [0.75]
 *   24 double  sigma_gamma      prior SD of gamma_j around 1 (> 0)          [0.75]
 *   32 double  a_tau            Gamma shape on tau_j (> 1)                  [10.0]
 *   40 double  b_tau            Gamma rate on tau_j (> 0)                   [7.5]
 *   48 double  eps_outer        outer stop: max|theta - theta_prev| (>= 0)  [1e-7]
 *   56 double  eps_grad         inner stop: max|gradient| (>= 0)            [1e-9]
 *   64 double  eps_step         inner stop: max|accepted step| (>= 0)       [1e-9]
 *   72 double  eps_box          KKT active-set tolerance on gamma (>= 0)    [1e-12]
 *   80 double  armijo_c1        Armijo constant (0 < c1 < 1)                [1e-4]
 *   88 double  tau_floor        strict lower guard for tau_j (> 0)          [1e-9]
 *   96 int32_t c_min_obs        Phase 1 guard: min comparisons (>= 0)       [6]
 *  100 int32_t max_outer_iters  T_outer (>= 0)                              [15]
 *  104 int32_t max_inner_iters  T_inner, Newton steps per block (>= 0)      [25]
 *  108 int32_t max_backtracks   step halvings per line search (>= 1)        [60]
 */
typedef struct judging_track_config {
  double lambda;
  double lambda_beta;
  double podium_weight;
  double sigma_gamma;
  double a_tau;
  double b_tau;
  double eps_outer;
  double eps_grad;
  double eps_step;
  double eps_box;
  double armijo_c1;
  double tau_floor;
  int32_t c_min_obs;
  int32_t max_outer_iters;
  int32_t max_inner_iters;
  int32_t max_backtracks;
} judging_track_config;

/**
 * Output of judging_track_fit(). The caller sets the three array pointers
 * before the call; the solver fills them and the scalar fields. The same
 * struct is the `fit` input of judging_track_uncertainty().
 *
 * wasm32 layout (size 40, align 8):
 *    0 double *theta              [N]  out: latent project qualities
 *    4 double *gamma              [J]  out: judge reliabilities in [0, 1]
 *    8 double *tau                [J]  out: judge thresholds (> 0)
 *   12 int32_t outer_iterations        out: outer iterations performed
 *   16 double beta0                    out: order/recency drift intercept
 *   24 double log_posterior            out: MAP objective L(psi, gamma, tau)
 *                                           (up to additive constants)
 *   32 int32_t converged               out: 1 if max|dtheta| < eps_outer
 *   36 int32_t reserved
 *
 * Judges with no comparisons and no podium get gamma_j = 1, tau_j = tau_0.
 */
typedef struct judging_track_fit_result {
  double *theta;
  double *gamma;
  double *tau;
  int32_t outer_iterations;
  double beta0;
  double log_posterior;
  int32_t converged;
  int32_t reserved;
} judging_track_fit_result;

/** Fill `out` with the tuned defaults. No-op if out is NULL. */
JUDGING_EXPORT("judging_track_config_default")
void judging_track_config_default(judging_track_config *out);

/** Exact scratch size (bytes) for judging_track_fit(). SIZE_MAX if invalid. */
JUDGING_EXPORT("judging_track_fit_scratch_bytes")
size_t judging_track_fit_scratch_bytes(int32_t n_projects, int32_t n_judges,
                                       int32_t n_comparisons);

/**
 * Algorithm 1: joint MAP estimate of (theta, beta0, gamma, tau).
 *
 * is_phase1_snapshot: when true, judges with |C_j| < c_min_obs keep gamma_j = 1
 * fixed and only tau_j is updated (1D Newton).
 *
 * Returns JUDGING_OK even if T_outer is exhausted (see out->converged).
 */
JUDGING_EXPORT("judging_track_fit")
int32_t judging_track_fit(const judging_track_data *data, const judging_track_config *config,
                          bool is_phase1_snapshot, judging_track_fit_result *out, void *scratch,
                          size_t scratch_bytes);

/* ============================================================================
 * Algorithm 2 — Calibrated uncertainty and shortlist
 * ========================================================================== */

/**
 * wasm32 layout (size 40, align 8):
 *    0 double  phi_max            upper clamp on phi (>= 1)                 [2.5]
 *    8 double  eps_den            phi denominator threshold (>= 0)          [1e-12]
 *   16 double  capture_threshold  rho_cap in (0, 1]                         [0.95]
 *   24 int32_t mc_draws           Monte Carlo draws M (>= 1)                [4000]
 *   28 int32_t k_top              K_top (>= 1)                              [3]
 *   32 int32_t shortlist_min      S_min (>= 1)                              [4]
 *   36 int32_t shortlist_max      S_max (>= S_min)                          [5]
 */
typedef struct judging_uncertainty_config {
  double phi_max;
  double eps_den;
  double capture_threshold;
  int32_t mc_draws;
  int32_t k_top;
  int32_t shortlist_min;
  int32_t shortlist_max;
} judging_uncertainty_config;

/**
 * Output of judging_track_uncertainty(). The caller sets the array pointers.
 *
 * wasm32 layout (size 48, align 8):
 *    0 double  *sigma          [N * N] out: project covariance (row-major,
 *                                      symmetric) = (H_temp^-1)[0:N, 0:N]
 *    4 double  *q              [N]     out: P(project p in Top-K_top)
 *    8 int32_t *order          [N]     out: projects sorted by q desc, then
 *                                      theta desc, then index asc
 *   12 int32_t shortlist_size          out: shortlist S = order[0 .. size)
 *   16 double  phi                     out: variance inflation factor
 *   24 double  capture                 out: Cap(S) = sum_{p in S} q_p / K_eff
 *                                      with K_eff = min(K_top, N); 1 if N == 0
 *   32 double  phi_num                 out: sum_j ||L^-1 g_j||^2 (0 if skipped)
 *   40 double  phi_den                 out: sum_j tr(M_j - M_j(2I - D)M_j)
 */
typedef struct judging_uncertainty_result {
  double *sigma;
  double *q;
  int32_t *order;
  int32_t shortlist_size;
  double phi;
  double capture;
  double phi_num;
  double phi_den;
} judging_uncertainty_result;

/** Fill `out` with the tuned defaults. No-op if out is NULL. */
JUDGING_EXPORT("judging_uncertainty_config_default")
void judging_uncertainty_config_default(judging_uncertainty_config *out);

/** Exact scratch size (bytes) for judging_track_uncertainty(). */
JUDGING_EXPORT("judging_track_uncertainty_scratch_bytes")
size_t judging_track_uncertainty_scratch_bytes(int32_t n_projects, int32_t n_judges,
                                               int32_t n_comparisons);

/**
 * Algorithm 2 at the estimate `fit` (theta[N], gamma[J], tau[J], beta0 are read;
 * typically the result of judging_track_fit on the same data/config).
 *
 * track_config supplies lambda, lambda_beta and podium_weight (the prior
 * precision Lambda and the likelihood); it is validated like in Algorithm 1.
 * compute_phi: when false, phi = 1 and the M_j computation is skipped.
 * seed: seeds xoshiro256** (via splitmix64) for the Monte Carlo draws; the
 *       result is a deterministic function of all inputs and the seed.
 */
JUDGING_EXPORT("judging_track_uncertainty")
int32_t judging_track_uncertainty(const judging_track_data *data,
                                  const judging_track_config *track_config,
                                  const judging_uncertainty_config *config,
                                  const judging_track_fit_result *fit, bool compute_phi,
                                  uint64_t seed, judging_uncertainty_result *out, void *scratch,
                                  size_t scratch_bytes);

/* ============================================================================
 * Algorithm 4 — Room-pooled challenge BLUP
 * ========================================================================== */

/**
 * wasm32 layout (size 48, align 8):
 *    0 double  lambda_mu        ridge on challenge intercepts (> 0)         [1e-8]
 *    8 double  lambda_u         ridge on judge leniency u_j (> 0)           [2.0]
 *   16 double  lambda_v         ridge on entrant merit v_cp (> 0)           [1.0]
 *   24 int32_t n_thresh         N_thresh (>= 1)                             [25]
 *   28 int32_t advance_small    A_small (>= 0)                              [2]
 *   32 int32_t advance_large    A_large (>= 0)                              [3]
 *   36 int32_t flag_zero_count  F_zero (>= 1)                               [2]
 *   40 int32_t rubric_max       R_max: I, X must lie in [0, R_max] (>= 1)   [3]
 *   44 int32_t reserved
 */
typedef struct judging_blup_config {
  double lambda_mu;
  double lambda_u;
  double lambda_v;
  int32_t n_thresh;
  int32_t advance_small;
  int32_t advance_large;
  int32_t flag_zero_count;
  int32_t rubric_max;
  int32_t reserved;
} judging_blup_config;

/**
 * Challenge rubric data for ONE room.
 *
 * Entrants (E = n_entrants): every (challenge, project) pair entered in this
 *   room, including never-visited ones. Pairs must be distinct.
 *     entrant_challenge[e] in [0, C), entrant_project[e] in [0, N)
 *   Entrant-indexed outputs are aligned with this list.
 *
 * Observations (O = n_observations): rubric entries (j, c, p, I, X); (c, p)
 *   must be one of the entrants; I, X in [0, rubric_max]; y = I + X.
 *
 * theta[N]: track latent quality used as the last tie-breaker (NULL -> zeros).
 * challenge_total_entrants[C]: N_c^total across ALL rooms (>= 0).
 *
 * wasm32 layout (size 60, align 4):
 *    0 int32_t n_projects     N >= 0
 *    4 int32_t n_judges       J >= 0
 *    8 int32_t n_challenges   C >= 0
 *   12 int32_t n_entrants     E >= 0
 *   16 int32_t n_observations O >= 0
 *   20 int32_t reserved
 *   24 const int32_t *entrant_challenge  [E]
 *   28 const int32_t *entrant_project    [E]
 *   32 const int32_t *obs_judge          [O]
 *   36 const int32_t *obs_challenge      [O]
 *   40 const int32_t *obs_project        [O]
 *   44 const int32_t *obs_integration    [O]
 *   48 const int32_t *obs_execution      [O]
 *   52 const double  *theta              [N] (nullable)
 *   56 const int32_t *challenge_total_entrants [C]
 */
typedef struct judging_blup_data {
  int32_t n_projects;
  int32_t n_judges;
  int32_t n_challenges;
  int32_t n_entrants;
  int32_t n_observations;
  int32_t reserved;
  const int32_t *entrant_challenge;
  const int32_t *entrant_project;
  const int32_t *obs_judge;
  const int32_t *obs_challenge;
  const int32_t *obs_project;
  const int32_t *obs_integration;
  const int32_t *obs_execution;
  const double *theta;
  const int32_t *challenge_total_entrants;
} judging_blup_data;

/**
 * Output of judging_challenge_blup(). The caller sets every array pointer.
 *
 * wasm32 layout (size 56, align 4):
 *    0 double  *mu                       [C] challenge intercepts (0 if inactive)
 *    4 double  *u                        [J] judge leniency (0 if no ratings)
 *    8 double  *v                        [E] BLUP merit v_cp (0 if unvisited)
 *   12 double  *mean_execution           [E] mean X over observations (0 if none)
 *   16 int32_t *obs_count                [E] number of observations
 *   20 int32_t *zero_integration_judges  [E] distinct judges with I == 0
 *   24 int32_t *flagged                  [E] 1 if zero_integration_judges >= F_zero
 *   28 int32_t *rank                     [E] 1-based rank within its challenge
 *   32 int32_t *advanced                 [E] 1 if rank <= advance_count[c]
 *   36 int32_t *order                    [E] entrant indices grouped by challenge
 *                                            (ascending c), best first in each
 *   40 int32_t *challenge_offsets        [C + 1] CSR offsets into `order`
 *   44 int32_t *advance_count            [C] A_c capped at the room's entrant
 *                                            count for c
 *   48 int32_t n_active_challenges           challenges with >= 1 observation
 *   52 int32_t n_active_entrants             entrants with >= 1 observation
 *
 * Ranking key within a challenge: (1) visited before unvisited, (2) v desc
 * (ties within 1e-9), (3) mean execution desc (ties within 1e-12), (4) theta
 * desc (ties within 1e-12), (5) project index asc.
 * Unvisited entrants can advance only when A_c exceeds the visited count.
 */
typedef struct judging_blup_result {
  double *mu;
  double *u;
  double *v;
  double *mean_execution;
  int32_t *obs_count;
  int32_t *zero_integration_judges;
  int32_t *flagged;
  int32_t *rank;
  int32_t *advanced;
  int32_t *order;
  int32_t *challenge_offsets;
  int32_t *advance_count;
  int32_t n_active_challenges;
  int32_t n_active_entrants;
} judging_blup_result;

/** Fill `out` with the tuned defaults. No-op if out is NULL. */
JUDGING_EXPORT("judging_blup_config_default")
void judging_blup_config_default(judging_blup_config *out);

/** Exact scratch size (bytes) for judging_challenge_blup(). */
JUDGING_EXPORT("judging_challenge_blup_scratch_bytes")
size_t judging_challenge_blup_scratch_bytes(int32_t n_projects, int32_t n_judges,
                                            int32_t n_challenges, int32_t n_entrants,
                                            int32_t n_observations);

/**
 * Algorithm 4: solves (A^T A + P) x = A^T y over x = [mu_active; u (all J);
 * v_active] by dense Cholesky, then ranks, advances and flags entrants.
 */
JUDGING_EXPORT("judging_challenge_blup")
int32_t judging_challenge_blup(const judging_blup_data *data, const judging_blup_config *config,
                               judging_blup_result *out, void *scratch, size_t scratch_bytes);

/* ============================================================================
 * Introspection helpers
 * ========================================================================== */

/** Struct identifiers for judging_struct_size(). */
enum judging_struct_id : int32_t {
  JUDGING_STRUCT_TRACK_DATA = 0,
  JUDGING_STRUCT_TRACK_CONFIG = 1,
  JUDGING_STRUCT_TRACK_FIT_RESULT = 2,
  JUDGING_STRUCT_UNCERTAINTY_CONFIG = 3,
  JUDGING_STRUCT_UNCERTAINTY_RESULT = 4,
  JUDGING_STRUCT_BLUP_CONFIG = 5,
  JUDGING_STRUCT_BLUP_DATA = 6,
  JUDGING_STRUCT_BLUP_RESULT = 7,
};

/** Returns JUDGING_ABI_VERSION. */
JUDGING_EXPORT("judging_abi_version")
int32_t judging_abi_version(void);

/** sizeof() of the struct identified by `id` (0 for unknown ids). */
JUDGING_EXPORT("judging_struct_size")
uint32_t judging_struct_size(int32_t id);

/** Address of the first byte of linear memory not used by static data/stack
 *  (8-byte aligned). Host-side allocators may start here. */
JUDGING_EXPORT("judging_heap_base")
uintptr_t judging_heap_base(void);

/** Pointer to a static NUL-terminated ASCII description of a status code. */
JUDGING_EXPORT("judging_status_string")
const char *judging_status_string(int32_t status);

#ifdef __cplusplus
}
#endif

/* Compile-time verification of the documented wasm32 layouts. */
#if defined(__wasm32__) && !defined(__cplusplus)
static_assert(sizeof(judging_track_data) == 48);
static_assert(offsetof(judging_track_data, comp_judge) == 16);
static_assert(offsetof(judging_track_data, podium_items) == 44);
static_assert(sizeof(judging_track_config) == 112);
static_assert(offsetof(judging_track_config, tau_floor) == 88);
static_assert(offsetof(judging_track_config, c_min_obs) == 96);
static_assert(offsetof(judging_track_config, max_backtracks) == 108);
static_assert(sizeof(judging_track_fit_result) == 40);
static_assert(offsetof(judging_track_fit_result, outer_iterations) == 12);
static_assert(offsetof(judging_track_fit_result, beta0) == 16);
static_assert(offsetof(judging_track_fit_result, log_posterior) == 24);
static_assert(offsetof(judging_track_fit_result, converged) == 32);
static_assert(sizeof(judging_uncertainty_config) == 40);
static_assert(offsetof(judging_uncertainty_config, mc_draws) == 24);
static_assert(offsetof(judging_uncertainty_config, shortlist_max) == 36);
static_assert(sizeof(judging_uncertainty_result) == 48);
static_assert(offsetof(judging_uncertainty_result, shortlist_size) == 12);
static_assert(offsetof(judging_uncertainty_result, phi) == 16);
static_assert(offsetof(judging_uncertainty_result, phi_den) == 40);
static_assert(sizeof(judging_blup_config) == 48);
static_assert(offsetof(judging_blup_config, n_thresh) == 24);
static_assert(offsetof(judging_blup_config, rubric_max) == 40);
static_assert(sizeof(judging_blup_data) == 60);
static_assert(offsetof(judging_blup_data, entrant_challenge) == 24);
static_assert(offsetof(judging_blup_data, theta) == 52);
static_assert(offsetof(judging_blup_data, challenge_total_entrants) == 56);
static_assert(sizeof(judging_blup_result) == 56);
static_assert(offsetof(judging_blup_result, advance_count) == 44);
static_assert(offsetof(judging_blup_result, n_active_entrants) == 52);
#endif

#endif /* HACKKU_JUDGING_H */
