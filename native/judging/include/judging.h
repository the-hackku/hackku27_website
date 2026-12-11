/**
 * @file judging.h
 * @brief Public C23/wasm32 ABI for HackKU room-level ranking, uncertainty
 *        quantification, and challenge BLUP scoring.
 *
 * Implements three per-room statistical routines documented in `docs/judging.md`:
 * - Track ranking (ordered logistic + Plackett-Luce joint MAP fit via
 *   alternating exact Newton): track_fit()
 * - Calibrated uncertainty, Monte Carlo Top-K probabilities, and adaptive
 *   finalist shortlist selection: track_uncertainty()
 * - Room-pooled challenge BLUP regression, ranking, size-adaptive advancement,
 *   and disqualification flags: challenge_blup()
 *
 * ABI conventions (wasm32):
 * - Pointers and `size_t` are 4 bytes; `int32_t` is 4 bytes; `double` is 8 bytes
 *   (8-byte aligned inside structs); `bool` is passed as `i32` (0 or non-zero);
 *   `uint64_t` is passed as `i64` (BigInt in JS).
 * - Structs are passed by pointer with no implicit padding (verified via
 *   `static_assert` and struct_size()).
 * - Matrices are dense row-major; variable-length per-judge lists use CSR
 *   (`offsets` of length J + 1 with `offsets[0] == 0`).
 * - All indices are 0-based. A pointer to a zero-length array may be NULL.
 *
 * Memory contract:
 * - No internal allocations or mutable global state; all entry points are pure
 *   and re-entrant. Use heap_base() to locate free linear memory.
 * - Callers supply an 8-byte aligned scratch buffer sized by the matching
 *   `*_scratch_bytes()` function (returns `SIZE_MAX` on invalid dimensions or
 *   overflow). Scratch may be NULL only when the required size is 0.
 * - Output arrays must not alias inputs or scratch. Outputs are unspecified on
 *   non-OK status.
 */
#ifndef HACKKU_JUDGING_H
#define HACKKU_JUDGING_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#if defined(__wasm__)
#define WASM_EXPORT(name) __attribute__((export_name(name), visibility("default")))
#else
#define WASM_EXPORT(name) __attribute__((visibility("default")))
#endif

/** @brief Version of the binary interface described in this header. */
#define ABI_VERSION 1

/**
 * @brief Status codes returned by solver entry points.
 */
enum status_code : int32_t {
  STATUS_OK = 0,                     /**< Operation succeeded. */
  STATUS_ERR_INVALID_ARG = 1,        /**< NULL pointer, negative dim, out-of-range index, or invalid value. */
  STATUS_ERR_INVALID_CONFIG = 2,     /**< Configuration parameter outside its mathematical domain. */
  STATUS_ERR_SCRATCH_TOO_SMALL = 3,  /**< Scratch buffer smaller than required by `*_scratch_bytes()`. */
  STATUS_ERR_SCRATCH_MISALIGNED = 4, /**< Scratch buffer pointer is not 8-byte aligned. */
  STATUS_ERR_CHOLESKY_FAILED = 5,    /**< Cholesky factorization failed on an expected SPD matrix. */
  STATUS_ERR_NUMERICAL = 6,          /**< Non-finite (NaN or Inf) value encountered during computation. */
  STATUS_ERR_SIZE_OVERFLOW = 7,      /**< Dimensions overflow the 32-bit address space. */
};

/**
 * @brief Observations for a single judging room (shared by track_fit() and
 *        track_uncertainty()).
 *
 * Comparisons (K records) are stored as parallel arrays with `comp_a[k] != comp_b[k]`
 * and `comp_rating[k]` in {-2, -1, +1, +2} ("a vs. b", +2 = a much better).
 * Visited sets V_j and podiums pi_j use CSR layout over [0, J). Every podium
 * item must be distinct and present in the judge's visited set.
 *
 * wasm32 layout (size 48, align 4):
 * -  0: `int32_t n_projects` (N >= 0)
 * -  4: `int32_t n_judges` (J >= 0)
 * -  8: `int32_t n_comparisons` (K >= 0)
 * - 12: `int32_t reserved` (must be 0)
 * - 16: `const int32_t *comp_judge` [K]
 * - 20: `const int32_t *comp_a` [K]
 * - 24: `const int32_t *comp_b` [K]
 * - 28: `const int32_t *comp_rating` [K]
 * - 32: `const int32_t *visited_offsets` [J + 1]
 * - 36: `const int32_t *visited_items` [visited_offsets[J]]
 * - 40: `const int32_t *podium_offsets` [J + 1]
 * - 44: `const int32_t *podium_items` [podium_offsets[J]]
 */
typedef struct track_data {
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
} track_data;

/**
 * @brief Hyperparameters for the track ranking MAP model.
 *
 * Defaults populated by track_config_default() match the tuned hyperparameters
 * in `docs/judging.md`.
 *
 * wasm32 layout (size 112, align 8):
 * -   0: `double lambda`          Prior precision on theta (> 0) [0.30]
 * -   8: `double lambda_beta`     Prior precision on beta0 (> 0) [1.0]
 * -  16: `double podium_weight`   Plackett-Luce weight w (>= 0) [0.75]
 * -  24: `double sigma_gamma`     Prior SD of gamma_j around 1 (> 0) [0.75]
 * -  32: `double a_tau`           Gamma shape on tau_j (> 1) [10.0]
 * -  40: `double b_tau`           Gamma rate on tau_j (> 0) [7.5]
 * -  48: `double eps_outer`       Outer convergence tolerance on max|dtheta| (>= 0) [1e-7]
 * -  56: `double eps_grad`        Inner gradient stopping tolerance (>= 0) [1e-9]
 * -  64: `double eps_step`        Inner step-size stopping tolerance (>= 0) [1e-9]
 * -  72: `double eps_box`         KKT active-set tolerance on gamma in [0, 1] [1e-12]
 * -  80: `double armijo_c1`       Armijo backtracking constant (0 < c1 < 1) [1e-4]
 * -  88: `double tau_floor`       Strict lower guard for tau_j (> 0) [1e-9]
 * -  96: `int32_t c_min_obs`      Phase 1 snapshot minimum comparisons to fit gamma (>= 0) [6]
 * - 100: `int32_t max_outer_iters` Maximum outer alternating iterations (>= 0) [15]
 * - 104: `int32_t max_inner_iters` Maximum inner Newton steps per block (>= 0) [25]
 * - 108: `int32_t max_backtracks`  Maximum step halvings per line search (>= 1) [60]
 */
typedef struct track_config {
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
} track_config;

/**
 * @brief Output of track_fit() and fitted-parameter input to track_uncertainty().
 *
 * Callers populate the three array pointers before calling track_fit(). Judges
 * with no comparisons and no podium receive `gamma[j] = 1` and `tau[j] = (a_tau - 1) / b_tau`.
 *
 * wasm32 layout (size 40, align 8):
 * -  0: `double *theta`          [N] Latent project qualities
 * -  4: `double *gamma`          [J] Judge reliability weights in [0, 1]
 * -  8: `double *tau`            [J] Judge comparison thresholds (> 0)
 * - 12: `int32_t outer_iterations` Outer iterations completed
 * - 16: `double beta0`           Global sequential order-drift intercept
 * - 24: `double log_posterior`   Joint MAP objective value (up to additive constants)
 * - 32: `int32_t converged`      1 if max|dtheta| < eps_outer, 0 otherwise
 * - 36: `int32_t reserved`
 */
typedef struct track_fit_result {
  double *theta;
  double *gamma;
  double *tau;
  int32_t outer_iterations;
  double beta0;
  double log_posterior;
  int32_t converged;
  int32_t reserved;
} track_fit_result;

/**
 * @brief Populate a track_config struct with the tuned defaults from `docs/judging.md`.
 *
 * @param[out] out Target configuration struct (no-op if NULL).
 */
WASM_EXPORT("track_config_default")
void track_config_default(track_config *out);

/**
 * @brief Compute the exact scratch buffer size in bytes required by track_fit().
 *
 * @param n_projects    Number of projects in the room (N >= 0).
 * @param n_judges      Number of judges in the room (J >= 0).
 * @param n_comparisons Number of pairwise comparisons (K >= 0).
 * @return Required scratch size in bytes, or `SIZE_MAX` on invalid dimensions or overflow.
 */
WASM_EXPORT("track_fit_scratch_bytes")
size_t track_fit_scratch_bytes(int32_t n_projects, int32_t n_judges, int32_t n_comparisons);

/**
 * @brief Fit the track ranking joint MAP model via alternating exact Newton.
 *
 * Maximizes the combined ordered logistic comparison likelihood, Plackett-Luce
 * podium likelihood, and Gaussian/Gamma priors over `(theta, beta0, gamma, tau)`.
 * Returns `STATUS_OK` even if `max_outer_iters` is reached (check `out->converged`).
 *
 * @param data               Validated room observations.
 * @param config             Model and optimizer hyperparameters.
 * @param is_phase1_snapshot When true, holds `gamma_j = 1` fixed for judges with
 *                           fewer than `config->c_min_obs` comparisons.
 * @param[out] out           Caller-allocated result struct and output arrays.
 * @param scratch            8-byte aligned caller-provided scratch buffer.
 * @param scratch_bytes      Size of `scratch` in bytes.
 * @return A ::status_code value (`STATUS_OK` on success).
 */
WASM_EXPORT("track_fit")
int32_t track_fit(const track_data *data, const track_config *config, bool is_phase1_snapshot,
                  track_fit_result *out, void *scratch, size_t scratch_bytes);

/**
 * @brief Configuration for calibrated uncertainty and adaptive shortlist selection.
 *
 * wasm32 layout (size 40, align 8):
 * -  0: `double phi_max`           Upper clamp on variance inflation phi (>= 1) [2.5]
 * -  8: `double eps_den`           Minimum denominator for phi ratio (>= 0) [1e-12]
 * - 16: `double capture_threshold` Expected Top-K capture cutoff in (0, 1] [0.95]
 * - 24: `int32_t mc_draws`         Monte Carlo sample count M (>= 1) [4000]
 * - 28: `int32_t k_top`            Target top-K rank cutoff (>= 1) [3]
 * - 32: `int32_t shortlist_min`    Minimum finalist shortlist size (>= 1) [4]
 * - 36: `int32_t shortlist_max`    Maximum finalist shortlist size (>= shortlist_min) [5]
 */
typedef struct uncertainty_config {
  double phi_max;
  double eps_den;
  double capture_threshold;
  int32_t mc_draws;
  int32_t k_top;
  int32_t shortlist_min;
  int32_t shortlist_max;
} uncertainty_config;

/**
 * @brief Output of track_uncertainty().
 *
 * Callers populate `sigma`, `q`, and `order` before calling track_uncertainty().
 *
 * wasm32 layout (size 48, align 8):
 * -  0: `double *sigma`          [N * N] Row-major symmetric tempered covariance submatrix
 * -  4: `double *q`              [N] Marginal probability that project p is in Top-K
 * -  8: `int32_t *order`         [N] Project indices sorted by q desc, theta desc, index asc
 * - 12: `int32_t shortlist_size` Finalist count S (`order[0 .. S)`)
 * - 16: `double phi`             Judge-clustered variance inflation factor
 * - 24: `double capture`         Expected Top-K capture `sum_{p in S} q_p / min(K, N)` (1 if N == 0)
 * - 32: `double phi_num`         Numerator `sum_j ||L^-1 g_j||^2` (0 if `compute_phi` is false)
 * - 40: `double phi_den`         Denominator `sum_j tr(M_j - M_j(2I - D)M_j)` (0 if skipped)
 */
typedef struct uncertainty_result {
  double *sigma;
  double *q;
  int32_t *order;
  int32_t shortlist_size;
  double phi;
  double capture;
  double phi_num;
  double phi_den;
} uncertainty_result;

/**
 * @brief Populate an uncertainty_config struct with the tuned defaults from `docs/judging.md`.
 *
 * @param[out] out Target configuration struct (no-op if NULL).
 */
WASM_EXPORT("uncertainty_config_default")
void uncertainty_config_default(uncertainty_config *out);

/**
 * @brief Compute the exact scratch buffer size in bytes required by track_uncertainty().
 *
 * @param n_projects    Number of projects in the room (N >= 0).
 * @param n_judges      Number of judges in the room (J >= 0).
 * @param n_comparisons Number of pairwise comparisons (K >= 0).
 * @return Required scratch size in bytes, or `SIZE_MAX` on invalid dimensions or overflow.
 */
WASM_EXPORT("track_uncertainty_scratch_bytes")
size_t track_uncertainty_scratch_bytes(int32_t n_projects, int32_t n_judges,
                                       int32_t n_comparisons);

/**
 * @brief Compute judge-clustered variance inflation, tempered Laplace covariance,
 *        Monte Carlo Top-K probabilities, and the adaptive finalist shortlist.
 *
 * @param data          Room observations used for the fit.
 * @param track_config  Track model configuration supplying priors and podium weight.
 * @param config        Uncertainty and shortlist hyperparameters.
 * @param fit           Fitted `(theta, beta0, gamma, tau)` from track_fit().
 * @param compute_phi   When false, sets `phi = 1` and skips clustered variance inflation.
 * @param seed          64-bit seed for deterministic xoshiro256** Monte Carlo draws.
 * @param[out] out      Caller-allocated result struct and output arrays.
 * @param scratch       8-byte aligned caller-provided scratch buffer.
 * @param scratch_bytes Size of `scratch` in bytes.
 * @return A ::status_code value (`STATUS_OK` on success).
 */
WASM_EXPORT("track_uncertainty")
int32_t track_uncertainty(const track_data *data, const track_config *track_config,
                          const uncertainty_config *config, const track_fit_result *fit,
                          bool compute_phi, uint64_t seed, uncertainty_result *out, void *scratch,
                          size_t scratch_bytes);

/**
 * @brief Hyperparameters for room-pooled challenge BLUP scoring and advancement.
 *
 * wasm32 layout (size 48, align 8):
 * -  0: `double lambda_mu`       Ridge penalty on challenge intercepts (> 0) [1e-8]
 * -  8: `double lambda_u`        Ridge penalty on judge leniency u_j (> 0) [2.0]
 * - 16: `double lambda_v`        Ridge penalty on entrant merit v_cp (> 0) [1.0]
 * - 24: `int32_t n_thresh`       Cross-room entrant threshold for large advancement (>= 1) [25]
 * - 28: `int32_t advance_small`  Per-room finalists when total entrants < n_thresh (>= 0) [2]
 * - 32: `int32_t advance_large`  Per-room finalists when total entrants >= n_thresh (>= 0) [3]
 * - 36: `int32_t flag_zero_count` Distinct zero-integration judges needed to flag (>= 1) [2]
 * - 40: `int32_t rubric_max`     Maximum allowed rubric score per dimension (>= 1) [3]
 * - 44: `int32_t reserved`
 */
typedef struct blup_config {
  double lambda_mu;
  double lambda_u;
  double lambda_v;
  int32_t n_thresh;
  int32_t advance_small;
  int32_t advance_large;
  int32_t flag_zero_count;
  int32_t rubric_max;
  int32_t reserved;
} blup_config;

/**
 * @brief Challenge rubric observations and entrant list for a single room.
 *
 * Entrants (E distinct `(challenge, project)` pairs) define the indexing of all
 * entrant-aligned outputs, including unvisited entrants. Each observation must
 * reference a registered entrant with `integration` and `execution` in `[0, rubric_max]`.
 *
 * wasm32 layout (size 60, align 4):
 * -  0: `int32_t n_projects`     N >= 0
 * -  4: `int32_t n_judges`       J >= 0
 * -  8: `int32_t n_challenges`   C >= 0
 * - 12: `int32_t n_entrants`     E >= 0
 * - 16: `int32_t n_observations` O >= 0
 * - 20: `int32_t reserved`
 * - 24: `const int32_t *entrant_challenge` [E]
 * - 28: `const int32_t *entrant_project`   [E]
 * - 32: `const int32_t *obs_judge`         [O]
 * - 36: `const int32_t *obs_challenge`     [O]
 * - 40: `const int32_t *obs_project`       [O]
 * - 44: `const int32_t *obs_integration`   [O]
 * - 48: `const int32_t *obs_execution`     [O]
 * - 52: `const double *theta`              [N] Optional track quality tie-breaker (nullable)
 * - 56: `const int32_t *challenge_total_entrants` [C] Total entrants across all rooms (>= 0)
 */
typedef struct blup_data {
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
} blup_data;

/**
 * @brief Output of challenge_blup().
 *
 * Callers populate every array pointer before calling challenge_blup(). Within
 * each challenge, entrants are ordered by: (1) visited before unvisited, (2) BLUP
 * merit `v` descending (tolerance 1e-9), (3) `mean_execution` descending (tolerance
 * 1e-12), (4) `theta` descending (tolerance 1e-12), (5) project index ascending.
 *
 * wasm32 layout (size 56, align 4):
 * -  0: `double *mu`                      [C] Challenge intercepts (0 if inactive)
 * -  4: `double *u`                       [J] Judge leniency estimates (0 if no ratings)
 * -  8: `double *v`                       [E] Entrant BLUP merit (0 if unvisited)
 * - 12: `double *mean_execution`          [E] Mean execution score (0 if unvisited)
 * - 16: `int32_t *obs_count`              [E] Observation count per entrant
 * - 20: `int32_t *zero_integration_judges` [E] Distinct judges scoring integration == 0
 * - 24: `int32_t *flagged`                [E] 1 if zero_integration_judges >= flag_zero_count
 * - 28: `int32_t *rank`                   [E] 1-based rank within challenge
 * - 32: `int32_t *advanced`               [E] 1 if rank <= advance_count[c]
 * - 36: `int32_t *order`                  [E] Entrant indices grouped by challenge, best first
 * - 40: `int32_t *challenge_offsets`      [C + 1] CSR offsets into `order`
 * - 44: `int32_t *advance_count`          [C] Finalists advancing per challenge (capped by room count)
 * - 48: `int32_t n_active_challenges`     Challenges with at least one observation
 * - 52: `int32_t n_active_entrants`       Entrants with at least one observation
 */
typedef struct blup_result {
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
} blup_result;

/**
 * @brief Populate a blup_config struct with the tuned defaults from `docs/judging.md`.
 *
 * @param[out] out Target configuration struct (no-op if NULL).
 */
WASM_EXPORT("blup_config_default")
void blup_config_default(blup_config *out);

/**
 * @brief Compute the exact scratch buffer size in bytes required by challenge_blup().
 *
 * @param n_projects     Number of projects in the room (N >= 0).
 * @param n_judges       Number of judges in the room (J >= 0).
 * @param n_challenges   Number of challenges (C >= 0).
 * @param n_entrants     Number of (challenge, project) entrants (E >= 0).
 * @param n_observations Number of rubric observations (O >= 0).
 * @return Required scratch size in bytes, or `SIZE_MAX` on invalid dimensions or overflow.
 */
WASM_EXPORT("challenge_blup_scratch_bytes")
size_t challenge_blup_scratch_bytes(int32_t n_projects, int32_t n_judges, int32_t n_challenges,
                                    int32_t n_entrants, int32_t n_observations);

/**
 * @brief Solve room-pooled challenge BLUP ridge regression, rank entrants,
 *        apply size-adaptive advancement, and compute disqualification flags.
 *
 * Solves `(A^T A + P) x = A^T y` over `x = [mu_active; u; v_active]` via dense
 * Cholesky factorization.
 *
 * @param data          Room challenge entrants and rubric observations.
 * @param config        BLUP ridge penalties, advancement thresholds, and flag rules.
 * @param[out] out      Caller-allocated result struct and output arrays.
 * @param scratch       8-byte aligned caller-provided scratch buffer.
 * @param scratch_bytes Size of `scratch` in bytes.
 * @return A ::status_code value (`STATUS_OK` on success).
 */
WASM_EXPORT("challenge_blup")
int32_t challenge_blup(const blup_data *data, const blup_config *config, blup_result *out,
                       void *scratch, size_t scratch_bytes);

/**
 * @brief Struct identifiers accepted by struct_size().
 */
enum abi_struct_id : int32_t {
  ABI_STRUCT_TRACK_DATA = 0,
  ABI_STRUCT_TRACK_CONFIG = 1,
  ABI_STRUCT_TRACK_FIT_RESULT = 2,
  ABI_STRUCT_UNCERTAINTY_CONFIG = 3,
  ABI_STRUCT_UNCERTAINTY_RESULT = 4,
  ABI_STRUCT_BLUP_CONFIG = 5,
  ABI_STRUCT_BLUP_DATA = 6,
  ABI_STRUCT_BLUP_RESULT = 7,
};

/**
 * @brief Return the compiled ABI version number (::ABI_VERSION).
 *
 * @return Integer ABI version.
 */
WASM_EXPORT("abi_version")
int32_t abi_version(void);

/**
 * @brief Return `sizeof()` for the ABI struct identified by `id`.
 *
 * @param id Member of ::abi_struct_id.
 * @return Struct size in bytes, or 0 for an unknown identifier.
 */
WASM_EXPORT("struct_size")
uint32_t struct_size(int32_t id);

/**
 * @brief Return the 8-byte aligned start address of free linear memory.
 *
 * @return First usable heap byte address after static data and stack.
 */
WASM_EXPORT("heap_base")
uintptr_t heap_base(void);

/**
 * @brief Return a static NUL-terminated ASCII description of a status code.
 *
 * @param status Member of ::status_code.
 * @return Static human-readable status message.
 */
WASM_EXPORT("status_string")
const char *status_string(int32_t status);

#ifdef __cplusplus
}
#endif

#if defined(__wasm32__) && !defined(__cplusplus)
static_assert(sizeof(track_data) == 48);
static_assert(offsetof(track_data, comp_judge) == 16);
static_assert(offsetof(track_data, podium_items) == 44);
static_assert(sizeof(track_config) == 112);
static_assert(offsetof(track_config, tau_floor) == 88);
static_assert(offsetof(track_config, c_min_obs) == 96);
static_assert(offsetof(track_config, max_backtracks) == 108);
static_assert(sizeof(track_fit_result) == 40);
static_assert(offsetof(track_fit_result, outer_iterations) == 12);
static_assert(offsetof(track_fit_result, beta0) == 16);
static_assert(offsetof(track_fit_result, log_posterior) == 24);
static_assert(offsetof(track_fit_result, converged) == 32);
static_assert(sizeof(uncertainty_config) == 40);
static_assert(offsetof(uncertainty_config, mc_draws) == 24);
static_assert(offsetof(uncertainty_config, shortlist_max) == 36);
static_assert(sizeof(uncertainty_result) == 48);
static_assert(offsetof(uncertainty_result, shortlist_size) == 12);
static_assert(offsetof(uncertainty_result, phi) == 16);
static_assert(offsetof(uncertainty_result, phi_den) == 40);
static_assert(sizeof(blup_config) == 48);
static_assert(offsetof(blup_config, n_thresh) == 24);
static_assert(offsetof(blup_config, rubric_max) == 40);
static_assert(sizeof(blup_data) == 60);
static_assert(offsetof(blup_data, entrant_challenge) == 24);
static_assert(offsetof(blup_data, theta) == 52);
static_assert(offsetof(blup_data, challenge_total_entrants) == 56);
static_assert(sizeof(blup_result) == 56);
static_assert(offsetof(blup_result, advance_count) == 44);
static_assert(offsetof(blup_result, n_active_entrants) == 52);
#endif

#endif /* HACKKU_JUDGING_H */
