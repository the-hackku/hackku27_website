/**
 * @file internal.h
 * @brief Private helpers, scratch arena, linear algebra, PRNG, sorting, and
 *        shared track-model declarations across internal translation units.
 */
#ifndef INTERNAL_H
#define INTERNAL_H

#include <float.h>
#include <limits.h>
#include <stddef.h>
#include <stdint.h>

#include <openlibm_math.h>

#include "judging.h"

#define INTERNAL_FN __attribute__((visibility("hidden")))

constexpr double MATH_PI = 3.14159265358979323846264338327950288;

/**
 * @brief Check whether a double-precision value is finite (not NaN or Inf).
 *
 * @param x Value to test.
 * @return True if `x` is finite.
 */
static inline bool is_finite_f64(double x) { return __builtin_isfinite(x); }

/**
 * @brief Return the larger of two double-precision values.
 *
 * @param a First value.
 * @param b Second value.
 * @return Maximum of `a` and `b`.
 */
static inline double max_f64(double a, double b) { return a > b ? a : b; }

/**
 * @brief Return the smaller of two double-precision values.
 *
 * @param a First value.
 * @param b Second value.
 * @return Minimum of `a` and `b`.
 */
static inline double min_f64(double a, double b) { return a < b ? a : b; }

/**
 * @brief Clamp a double-precision value to `[lo, hi]`.
 *
 * @param x  Input value.
 * @param lo Lower bound.
 * @param hi Upper bound.
 * @return Clamped value.
 */
static inline double clamp_f64(double x, double lo, double hi) {
  return x < lo ? lo : (x > hi ? hi : x);
}

/**
 * @brief Return the smaller of two 32-bit signed integers.
 *
 * @param a First value.
 * @param b Second value.
 * @return Minimum of `a` and `b`.
 */
static inline int32_t min_i32(int32_t a, int32_t b) { return a < b ? a : b; }

/**
 * @brief Bump allocator over a caller-provided scratch buffer.
 *
 * When `base == nullptr`, operates in sizing mode and only tracks total aligned
 * byte usage so `*_scratch_bytes()` and solver allocations share one layout.
 */
typedef struct scratch_arena {
  unsigned char *base;
  size_t used;
  bool overflow;
} scratch_arena;

/**
 * @brief Initialize a scratch arena.
 *
 * @param[out] arena Arena state to initialize.
 * @param base       Backing 8-byte aligned buffer, or `nullptr` for sizing mode.
 */
static inline void scratch_arena_init(scratch_arena *arena, void *base) {
  arena->base = (unsigned char *)base;
  arena->used = 0;
  arena->overflow = false;
}

/**
 * @brief Reserve an 8-byte aligned array slice from a scratch arena.
 *
 * @param arena Arena state.
 * @param count Number of elements.
 * @param elem  Size of each element in bytes.
 * @return Pointer to the reserved slice, or `nullptr` in sizing mode or on overflow.
 */
static inline void *scratch_arena_alloc(scratch_arena *arena, size_t count, size_t elem) {
  size_t bytes = 0;
  size_t start = 0;
  size_t end = 0;
  if (arena->overflow || __builtin_mul_overflow(count, elem, &bytes) ||
      __builtin_add_overflow(arena->used, (size_t)7, &start)) {
    arena->overflow = true;
    return nullptr;
  }
  start &= ~(size_t)7;
  if (__builtin_add_overflow(start, bytes, &end)) {
    arena->overflow = true;
    return nullptr;
  }
  arena->used = end;
  return arena->base == nullptr ? nullptr : (void *)(arena->base + start);
}

/**
 * @brief Multiply two non-negative 64-bit dimensions into `size_t` with overflow detection.
 *
 * @param a        First factor (>= 0).
 * @param b        Second factor (>= 0).
 * @param[out] out Product `a * b` on success.
 * @return True if both inputs are non-negative and fit in `size_t` without overflow.
 */
static inline bool checked_mul_size(int64_t a, int64_t b, size_t *out) {
  if (a < 0 || b < 0 || (uint64_t)a > SIZE_MAX || (uint64_t)b > SIZE_MAX) return false;
  return !__builtin_mul_overflow((size_t)a, (size_t)b, out);
}

/**
 * @brief Validate a caller-supplied scratch pointer and size against a requirement.
 *
 * @param scratch       Caller-supplied scratch pointer.
 * @param scratch_bytes Available size in bytes.
 * @param required      Minimum required size in bytes.
 * @return `STATUS_OK`, or the corresponding alignment/size/argument error code.
 */
static inline int32_t validate_scratch_buffer(const void *scratch, size_t scratch_bytes,
                                              size_t required) {
  if (required == 0) return STATUS_OK;
  if (scratch == nullptr) return STATUS_ERR_INVALID_ARG;
  if (((uintptr_t)scratch & 7u) != 0) return STATUS_ERR_SCRATCH_MISALIGNED;
  if (scratch_bytes < required) return STATUS_ERR_SCRATCH_TOO_SMALL;
  return STATUS_OK;
}

/**
 * @brief In-place Cholesky factorization `A = L L^T` for row-major `n x n` matrix `A`.
 *
 * Reads only the lower triangle of `a`. On success, overwrites the lower triangle
 * with `L` and zeroes the strict upper triangle.
 *
 * @param[in,out] a Dense row-major `n x n` symmetric matrix.
 * @param n         Matrix dimension.
 * @return True on success; false if any pivot is non-positive or non-finite.
 */
INTERNAL_FN bool cholesky_decompose(double *a, int32_t n);

/**
 * @brief Solve lower-triangular system `L y = b` in place (`b <- y`).
 *
 * @param l      Lower-triangular row-major `n x n` matrix `L`.
 * @param n      System dimension.
 * @param[in,out] b Right-hand side vector, overwritten with solution `y`.
 */
INTERNAL_FN void forward_substitute(const double *l, int32_t n, double *b);

/**
 * @brief Solve upper-triangular transpose system `L^T x = y` in place (`y <- x`).
 *
 * @param l      Lower-triangular row-major `n x n` matrix `L`.
 * @param n      System dimension.
 * @param[in,out] y Right-hand side vector, overwritten with solution `x`.
 */
INTERNAL_FN void backward_substitute(const double *l, int32_t n, double *y);

/**
 * @brief Invert a lower-triangular row-major `n x n` matrix `L` into `linv`.
 *
 * @param l         Lower-triangular `n x n` matrix `L`.
 * @param n         Matrix dimension.
 * @param[out] linv Destination `n x n` matrix receiving `L^{-1}` (upper triangle zeroed).
 */
INTERNAL_FN void invert_lower_triangular(const double *l, int32_t n, double *linv);

/**
 * @brief Caller-owned state for xoshiro256** PRNG with cached Box-Muller spare.
 */
typedef struct prng_state {
  uint64_t s[4];
  double spare;
  bool has_spare;
} prng_state;

/**
 * @brief Seed a xoshiro256** PRNG state via splitmix64.
 *
 * @param[out] rng PRNG state to initialize.
 * @param seed     64-bit seed value.
 */
INTERNAL_FN void prng_seed(prng_state *rng, uint64_t seed);

/**
 * @brief Advance xoshiro256** and return the next 64-bit unsigned integer.
 *
 * @param[in,out] rng PRNG state.
 * @return Next 64-bit pseudorandom integer.
 */
INTERNAL_FN uint64_t prng_next_u64(prng_state *rng);

/**
 * @brief Draw a uniform double in the open interval `(0, 1)`.
 *
 * @param[in,out] rng PRNG state.
 * @return Uniformly distributed sample strictly between 0 and 1.
 */
INTERNAL_FN double prng_uniform_open(prng_state *rng);

/**
 * @brief Draw a standard normal N(0, 1) variate using Box-Muller.
 *
 * @param[in,out] rng PRNG state (caches the second variate of each pair).
 * @return Standard normal sample.
 */
INTERNAL_FN double prng_standard_normal(prng_state *rng);

/**
 * @brief Comparator callback for index sorting.
 *
 * @param a   First index.
 * @param b   Second index.
 * @param ctx Opaque comparator context.
 * @return Negative if `a` precedes `b`, positive if `b` precedes `a`, 0 if equal.
 */
typedef int (*index_compare_fn)(int32_t a, int32_t b, const void *ctx);

/**
 * @brief Stable bottom-up merge sort over an array of `int32_t` indices.
 *
 * @param[in,out] idx Index array of length `n` to sort in place.
 * @param tmp         Temporary scratch array of length `n`.
 * @param n           Number of indices.
 * @param cmp         Ordering comparator.
 * @param ctx         Opaque context passed to `cmp`.
 */
INTERNAL_FN void merge_sort_indices(int32_t *idx, int32_t *tmp, int32_t n, index_compare_fn cmp,
                                    const void *ctx);

/**
 * @brief Validated room view and per-call scratch buffers shared by track fitting
 *        and calibrated uncertainty routines.
 */
typedef struct track_model_ctx {
  const track_data *data;
  const track_config *cfg;
  int32_t n_projects;
  int32_t n_judges;
  int32_t n_comparisons;
  int32_t psi_dim;
  const int32_t *comp_offsets;
  const int32_t *comp_index;
  uint8_t *removed;
  double *softmax_buf;
} track_model_ctx;

/**
 * @brief Scratch buffer slices backing track_model_ctx_init() and likelihood evaluation.
 */
typedef struct track_model_scratch {
  int32_t *visited_mark;
  int32_t *comp_offsets;
  int32_t *comp_index;
  uint8_t *removed;
  double *softmax_buf;
} track_model_scratch;

/**
 * @brief Reserve scratch slices needed by track_model_ctx_init().
 *
 * @param[in,out] arena         Scratch arena.
 * @param n_projects            Number of projects N.
 * @param n_judges              Number of judges J.
 * @param n_comparisons         Number of comparisons K.
 * @param[out] mem              Populated slice pointers.
 */
INTERNAL_FN void track_model_scratch_layout(scratch_arena *arena, int32_t n_projects,
                                            int32_t n_judges, int32_t n_comparisons,
                                            track_model_scratch *mem);

/**
 * @brief Validate dimensions and non-null array pointers of track_data.
 *
 * @param data Input room data.
 * @return `STATUS_OK` or an error ::status_code.
 */
INTERNAL_FN int32_t track_validate_data_shape(const track_data *data);

/**
 * @brief Validate mathematical domain constraints of track_config.
 *
 * @param cfg Input configuration.
 * @return `STATUS_OK` or an error ::status_code.
 */
INTERNAL_FN int32_t track_validate_config(const track_config *cfg);

/**
 * @brief Validate comparison/podium indices and build the per-judge CSR index.
 *
 * Requires track_validate_data_shape() to have succeeded.
 *
 * @param data     Room observations.
 * @param cfg      Track model configuration.
 * @param mem      Allocated scratch slices.
 * @param[out] ctx Initialized track model context.
 * @return `STATUS_OK` or `STATUS_ERR_INVALID_ARG`.
 */
INTERNAL_FN int32_t track_model_ctx_init(const track_data *data, const track_config *cfg,
                                         const track_model_scratch *mem, track_model_ctx *ctx);

/**
 * @brief Return the number of comparisons recorded by judge `j`.
 *
 * @param ctx Track model context.
 * @param j   Judge index in `[0, J)`.
 * @return Comparison count for judge `j`.
 */
static inline int32_t judge_comparison_count(const track_model_ctx *ctx, int32_t j) {
  return ctx->comp_offsets[j + 1] - ctx->comp_offsets[j];
}

/**
 * @brief Return the number of podium ranks recorded by judge `j`.
 *
 * @param ctx Track model context.
 * @param j   Judge index in `[0, J)`.
 * @return Podium length for judge `j`.
 */
static inline int32_t judge_podium_count(const track_model_ctx *ctx, int32_t j) {
  return ctx->data->podium_offsets[j + 1] - ctx->data->podium_offsets[j];
}

/**
 * @brief Evaluate the joint MAP objective for the track ranking model.
 *
 * @param ctx   Track model context.
 * @param theta Project quality vector of length N.
 * @param beta0 Order-drift intercept.
 * @param gamma Judge reliability weights of length J.
 * @param tau   Judge comparison thresholds of length J.
 * @return Joint MAP log-posterior value (up to additive constants).
 */
INTERNAL_FN double track_map_objective(const track_model_ctx *ctx, const double *theta,
                                       double beta0, const double *gamma, const double *tau);

/**
 * @brief Accumulate judge `j`'s data score and negative Hessian into `g` and `h`.
 *
 * Global parameter index `i` (projects `0..N-1`, `beta0` at `N`) is mapped through
 * `map[i]` when `map != nullptr`, or used directly when `map == nullptr`.
 *
 * @param ctx        Track model context.
 * @param j          Judge index.
 * @param theta      Project qualities of length N.
 * @param beta0      Order-drift intercept.
 * @param gamma_j    Judge reliability weight.
 * @param tau_j      Judge comparison threshold.
 * @param map        Optional global-to-local index map (nullable).
 * @param[in,out] g  Gradient accumulator of length `ld`.
 * @param[in,out] h  Row-major `ld x ld` negative Hessian accumulator (both triangles).
 * @param ld         Leading dimension of `g` and `h`.
 */
INTERNAL_FN void judge_accumulate_score_and_hessian(const track_model_ctx *ctx, int32_t j,
                                                    const double *theta, double beta0,
                                                    double gamma_j, double tau_j,
                                                    const int32_t *map, double *g, double *h,
                                                    int32_t ld);

/**
 * @brief Collect the active parameter support indices touched by judge `j`.
 *
 * Includes `beta0`, comparison endpoints, and `V_j` (when judge `j` has a podium).
 * `global_to_local` must be filled with `-1` on entry; on return
 * `global_to_local[support[i]] == i`. Restore with judge_reset_parameter_support().
 *
 * @param ctx                    Track model context.
 * @param j                      Judge index.
 * @param[in,out] global_to_local Map of length `N + 1` initialized to `-1`.
 * @param[out] support            Output array of global parameter indices.
 * @return Number of indices in the support.
 */
INTERNAL_FN int32_t judge_collect_parameter_support(const track_model_ctx *ctx, int32_t j,
                                                    int32_t *global_to_local, int32_t *support);

/**
 * @brief Reset entries modified by judge_collect_parameter_support() back to `-1`.
 *
 * @param[out] global_to_local Map to clear.
 * @param support              Support indices previously returned.
 * @param support_size         Number of entries in `support`.
 */
INTERNAL_FN void judge_reset_parameter_support(int32_t *global_to_local, const int32_t *support,
                                               int32_t support_size);

/**
 * @brief Value, gradient, and negative Hessian of a single judge's 2D objective
 *        in `(gamma_j, tau_j)`.
 */
typedef struct judge_2d_eval {
  double value;
  double grad_gamma;
  double grad_tau;
  double neg_hess_gg;
  double neg_hess_gt;
  double neg_hess_tt;
} judge_2d_eval;

/**
 * @brief Evaluate judge `j`'s 2D objective (likelihood + priors) in `(gamma_j, tau_j)`.
 *
 * @param ctx      Track model context.
 * @param j        Judge index.
 * @param theta    Project qualities of length N.
 * @param beta0    Order-drift intercept.
 * @param gamma_j  Judge reliability weight.
 * @param tau_j    Judge comparison threshold.
 * @param derivs   When true, also compute first and second partial derivatives.
 * @param[out] out Populated evaluation struct.
 */
INTERNAL_FN void judge_eval_2d_objective(const track_model_ctx *ctx, int32_t j,
                                         const double *theta, double beta0, double gamma_j,
                                         double tau_j, bool derivs, judge_2d_eval *out);

#endif /* INTERNAL_H */
