/*
 * internal.h — private helpers shared by the judging translation units.
 * Not part of the public ABI.
 */
#ifndef HACKKU_JUDGING_INTERNAL_H
#define HACKKU_JUDGING_INTERNAL_H

#include <float.h>
#include <limits.h>
#include <stddef.h>
#include <stdint.h>

#include <openlibm_math.h>

#include "judging.h"

#define JG_INTERNAL __attribute__((visibility("hidden")))

constexpr double JG_PI = 3.14159265358979323846264338327950288;

/* ---------------------------------------------------------------------------
 * Small scalar helpers
 * ------------------------------------------------------------------------- */
static inline bool jg_isfinite(double x) { return __builtin_isfinite(x); }
static inline double jg_max(double a, double b) { return a > b ? a : b; }
static inline double jg_min(double a, double b) { return a < b ? a : b; }
static inline double jg_clamp(double x, double lo, double hi) {
  return x < lo ? lo : (x > hi ? hi : x);
}
static inline int32_t jg_imin(int32_t a, int32_t b) { return a < b ? a : b; }

/* ---------------------------------------------------------------------------
 * Scratch arena: a bump allocator over the caller's buffer.
 *
 * In "sizing mode" (base == nullptr) it only accumulates the byte count, so the
 * *_scratch_bytes() functions and the solvers share one layout routine and can
 * never disagree. Every slice starts on an 8-byte boundary.
 * ------------------------------------------------------------------------- */
typedef struct jg_arena {
  unsigned char *base;
  size_t used;
  bool overflow;
} jg_arena;

static inline void jg_arena_init(jg_arena *a, void *base) {
  a->base = (unsigned char *)base;
  a->used = 0;
  a->overflow = false;
}

static inline void *jg_arena_alloc(jg_arena *a, size_t count, size_t elem) {
  size_t bytes = 0;
  size_t start = 0;
  size_t end = 0;
  if (a->overflow || __builtin_mul_overflow(count, elem, &bytes) ||
      __builtin_add_overflow(a->used, (size_t)7, &start)) {
    a->overflow = true;
    return nullptr;
  }
  start &= ~(size_t)7;
  if (__builtin_add_overflow(start, bytes, &end)) {
    a->overflow = true;
    return nullptr;
  }
  a->used = end;
  return a->base == nullptr ? nullptr : (void *)(a->base + start);
}

/** count = (size_t)a * (size_t)b with overflow detection (dims are >= 0). */
static inline bool jg_mul_size(int64_t a, int64_t b, size_t *out) {
  if (a < 0 || b < 0 || (uint64_t)a > SIZE_MAX || (uint64_t)b > SIZE_MAX) return false;
  return !__builtin_mul_overflow((size_t)a, (size_t)b, out);
}

/** Validates scratch pointer/size against a required byte count. */
static inline int32_t jg_check_scratch(const void *scratch, size_t scratch_bytes,
                                       size_t required) {
  if (required == 0) return JUDGING_OK;
  if (scratch == nullptr) return JUDGING_ERR_INVALID_ARG;
  if (((uintptr_t)scratch & 7u) != 0) return JUDGING_ERR_SCRATCH_MISALIGNED;
  if (scratch_bytes < required) return JUDGING_ERR_SCRATCH_TOO_SMALL;
  return JUDGING_OK;
}

/* ---------------------------------------------------------------------------
 * Dense linear algebra (linalg.c). Matrices are row-major n x n.
 * ------------------------------------------------------------------------- */

/** In-place Cholesky A = L L^T. On success the lower triangle holds L and the
 *  strict upper triangle is zeroed. Only the lower triangle of A is read.
 *  Returns false if a pivot is not strictly positive and finite. */
JG_INTERNAL bool jg_cholesky(double *a, int32_t n);

/** Solves L y = b in place (b <- y). */
JG_INTERNAL void jg_forward_subst(const double *l, int32_t n, double *b);

/** Solves L^T x = y in place (y <- x). */
JG_INTERNAL void jg_backward_subst(const double *l, int32_t n, double *y);

/** Writes L^{-1} (lower triangular, upper zeroed) into linv. */
JG_INTERNAL void jg_lower_inverse(const double *l, int32_t n, double *linv);

/* ---------------------------------------------------------------------------
 * PRNG (prng.c): xoshiro256** seeded through splitmix64 + Box-Muller.
 * ------------------------------------------------------------------------- */
typedef struct jg_rng {
  uint64_t s[4];
  double spare;
  bool has_spare;
} jg_rng;

JG_INTERNAL void jg_rng_seed(jg_rng *rng, uint64_t seed);
JG_INTERNAL uint64_t jg_rng_next(jg_rng *rng);
/** Uniform double in the open interval (0, 1). */
JG_INTERNAL double jg_rng_uniform(jg_rng *rng);
/** Standard normal N(0, 1) via Box-Muller (pairs cached in the state). */
JG_INTERNAL double jg_rng_normal(jg_rng *rng);

/* ---------------------------------------------------------------------------
 * Index sorting (sort.c): stable bottom-up merge sort of an index array.
 * cmp(a, b, ctx) < 0 means a sorts before b.
 * ------------------------------------------------------------------------- */
typedef int (*jg_cmp_fn)(int32_t a, int32_t b, const void *ctx);
JG_INTERNAL void jg_sort_indices(int32_t *idx, int32_t *tmp, int32_t n, jg_cmp_fn cmp,
                                 const void *ctx);

/* ---------------------------------------------------------------------------
 * Track model (track_model.c), shared by Algorithms 1 and 2.
 * ------------------------------------------------------------------------- */

/** Read-only view of a validated room plus per-call work buffers. */
typedef struct jg_track_ctx {
  const judging_track_data *data;
  const judging_track_config *cfg;
  int32_t n;              /* N projects */
  int32_t j;              /* J judges */
  int32_t k;              /* K comparisons */
  int32_t p;              /* N + 1 (psi dimension) */
  const int32_t *comp_offsets; /* [J + 1] comparisons grouped by judge (CSR) */
  const int32_t *comp_index;   /* [K] */
  uint8_t *removed;       /* [N] zero between calls */
  double *soft;           /* [N] softmax buffer */
} jg_track_ctx;

/** Scratch slices needed by jg_track_ctx_build (int32 vmark[N] is temporary). */
typedef struct jg_track_ctx_mem {
  int32_t *vmark;        /* [N] */
  int32_t *comp_offsets; /* [J + 1] */
  int32_t *comp_index;   /* [K] */
  uint8_t *removed;      /* [N] */
  double *soft;          /* [N] */
} jg_track_ctx_mem;

JG_INTERNAL void jg_track_ctx_layout(jg_arena *a, int32_t n, int32_t j, int32_t k,
                                     jg_track_ctx_mem *mem);

/** Dimension/pointer checks that need no scratch. */
JG_INTERNAL int32_t jg_track_check_shape(const judging_track_data *d);
JG_INTERNAL int32_t jg_track_check_config(const judging_track_config *c);

/** Validates indices (ranges, distinctness, podium within V_j) and builds the
 *  context. Requires jg_track_check_shape() == OK. */
JG_INTERNAL int32_t jg_track_ctx_build(const judging_track_data *d,
                                       const judging_track_config *cfg,
                                       const jg_track_ctx_mem *mem, jg_track_ctx *ctx);

static inline int32_t jg_judge_ncomp(const jg_track_ctx *c, int32_t j) {
  return c->comp_offsets[j + 1] - c->comp_offsets[j];
}
static inline int32_t jg_judge_npod(const jg_track_ctx *c, int32_t j) {
  return c->data->podium_offsets[j + 1] - c->data->podium_offsets[j];
}

/** Full MAP objective L(psi, gamma, tau) (Section 2.4). theta = psi[0:N). */
JG_INTERNAL double jg_track_objective(const jg_track_ctx *c, const double *theta, double beta0,
                                      const double *gamma, const double *tau);

/**
 * ADDS judge j's data score g_j = grad_psi L_j and negative Hessian
 * H_j = -hess_psi L_j into g (length ld) and H (ld x ld, both triangles).
 * Global psi index i (projects 0..N-1, beta0 = N) maps to map[i]; map == nullptr
 * means the identity.
 */
JG_INTERNAL void jg_judge_score_info(const jg_track_ctx *c, int32_t j, const double *theta,
                                     double beta0, double gamma_j, double tau_j,
                                     const int32_t *map, double *g, double *h, int32_t ld);

/**
 * Builds judge j's psi support (beta0 first, then comparison endpoints, then
 * V_j when a podium exists). loc[P] must be all -1 on entry; on return
 * loc[support[i]] == i. Returns the support size. Use jg_judge_support_reset().
 */
JG_INTERNAL int32_t jg_judge_support(const jg_track_ctx *c, int32_t j, int32_t *loc,
                                     int32_t *support);
JG_INTERNAL void jg_judge_support_reset(int32_t *loc, const int32_t *support, int32_t s);

/** 2D judge objective (Step B) and its derivatives in (gamma_j, tau_j). */
typedef struct jg_judge2d {
  double f;     /* L_j + gamma/tau log-priors */
  double g_g;   /* d f / d gamma */
  double g_t;   /* d f / d tau */
  double h_gg;  /* -d2 f / d gamma2 */
  double h_gt;  /* -d2 f / d gamma d tau */
  double h_tt;  /* -d2 f / d tau2 */
} jg_judge2d;

JG_INTERNAL void jg_judge_2d(const jg_track_ctx *c, int32_t j, const double *theta,
                             double beta0, double gamma_j, double tau_j, bool derivs,
                             jg_judge2d *out);

#endif /* HACKKU_JUDGING_INTERNAL_H */
