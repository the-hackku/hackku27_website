/**
 * @file challenge_blup.c
 * @brief Room-pooled challenge BLUP ridge regression, entrant ranking,
 *        size-adaptive advancement, and disqualification flags
 *        (see `docs/judging.md`, "Challenge Scoring").
 *
 * Accumulates the normal equations `(A^T A + P) x = A^T y` directly over
 * `x = [mu_active; u (all J judges); v_active]` without materializing the design
 * matrix `A`, then solves via dense Cholesky factorization.
 */
#include "internal.h"

/**
 * @brief Populate a blup_config struct with the tuned defaults from `docs/judging.md`.
 *
 * @param[out] out Target configuration struct (no-op if NULL).
 */
void blup_config_default(blup_config *out) {
  if (out == nullptr) return;
  *out = (blup_config){
      .lambda_mu = 1e-8,
      .lambda_u = 2.0,
      .lambda_v = 1.0,
      .n_thresh = 25,
      .advance_small = 2,
      .advance_large = 3,
      .flag_zero_count = 2,
      .rubric_max = 3,
      .reserved = 0,
  };
}

/**
 * @brief Scratch slices required by challenge_blup().
 */
typedef struct blup_scratch {
  int32_t *pair_to_entrant;
  int32_t *obs_entrant;
  int32_t *mu_index;
  int32_t *v_index;
  int32_t *entrant_obs_offsets;
  int32_t *entrant_obs_indices;
  int32_t *judge_stamp;
  int32_t *sort_tmp;
  double *rhs;
  double *normal_matrix;
} blup_scratch;

/**
 * @brief Reserve scratch slices for challenge_blup() from an arena.
 *
 * @param[in,out] arena  Scratch arena.
 * @param n_projects     Number of projects N.
 * @param n_judges       Number of judges J.
 * @param n_challenges   Number of challenges C.
 * @param n_entrants     Number of entrants E.
 * @param n_observations Number of observations O.
 * @param[out] mem       Populated scratch slice pointers.
 */
static void blup_scratch_layout(scratch_arena *arena, int32_t n_projects, int32_t n_judges,
                                int32_t n_challenges, int32_t n_entrants, int32_t n_observations,
                                blup_scratch *mem) {
  size_t cn = 0, nmax2 = 0;
  const int64_t nmax = (int64_t)n_challenges + (int64_t)n_judges + (int64_t)n_entrants;
  if (!checked_mul_size(n_challenges, n_projects, &cn) || !checked_mul_size(nmax, nmax, &nmax2) ||
      nmax > INT32_MAX)
    arena->overflow = true;
  mem->pair_to_entrant = scratch_arena_alloc(arena, cn, sizeof(int32_t));
  mem->obs_entrant = scratch_arena_alloc(arena, (size_t)n_observations, sizeof(int32_t));
  mem->mu_index = scratch_arena_alloc(arena, (size_t)n_challenges, sizeof(int32_t));
  mem->v_index = scratch_arena_alloc(arena, (size_t)n_entrants, sizeof(int32_t));
  mem->entrant_obs_offsets = scratch_arena_alloc(arena, (size_t)n_entrants + 1u, sizeof(int32_t));
  mem->entrant_obs_indices = scratch_arena_alloc(arena, (size_t)n_observations, sizeof(int32_t));
  mem->judge_stamp = scratch_arena_alloc(arena, (size_t)n_judges, sizeof(int32_t));
  mem->sort_tmp = scratch_arena_alloc(arena, (size_t)n_entrants, sizeof(int32_t));
  mem->rhs = scratch_arena_alloc(arena, (size_t)nmax, sizeof(double));
  mem->normal_matrix = scratch_arena_alloc(arena, nmax2, sizeof(double));
}

/**
 * @brief Check whether challenge BLUP dimensions are non-negative and within index limits.
 *
 * @param n_projects     Number of projects N.
 * @param n_judges       Number of judges J.
 * @param n_challenges   Number of challenges C.
 * @param n_entrants     Number of entrants E.
 * @param n_observations Number of observations O.
 * @return True if all dimensions are valid.
 */
static bool blup_dimensions_valid(int32_t n_projects, int32_t n_judges, int32_t n_challenges,
                                  int32_t n_entrants, int32_t n_observations) {
  return n_projects >= 0 && n_judges >= 0 && n_challenges >= 0 && n_entrants >= 0 &&
         n_observations >= 0 && n_entrants < INT32_MAX && n_challenges < INT32_MAX;
}

/**
 * @brief Compute the exact scratch buffer size in bytes required by challenge_blup().
 *
 * @param n_projects     Number of projects N.
 * @param n_judges       Number of judges J.
 * @param n_challenges   Number of challenges C.
 * @param n_entrants     Number of entrants E.
 * @param n_observations Number of observations O.
 * @return Required scratch size in bytes, or `SIZE_MAX` on invalid dimensions or overflow.
 */
size_t challenge_blup_scratch_bytes(int32_t n_projects, int32_t n_judges, int32_t n_challenges,
                                    int32_t n_entrants, int32_t n_observations) {
  if (!blup_dimensions_valid(n_projects, n_judges, n_challenges, n_entrants, n_observations))
    return SIZE_MAX;
  scratch_arena arena;
  blup_scratch mem;
  scratch_arena_init(&arena, nullptr);
  blup_scratch_layout(&arena, n_projects, n_judges, n_challenges, n_entrants, n_observations, &mem);
  return arena.overflow ? SIZE_MAX : arena.used;
}

/**
 * @brief Validate mathematical domain constraints of blup_config.
 *
 * @param cfg Input BLUP configuration.
 * @return `STATUS_OK` or an error ::status_code.
 */
static int32_t blup_validate_config(const blup_config *cfg) {
  if (cfg == nullptr) return STATUS_ERR_INVALID_ARG;
  if (!is_finite_f64(cfg->lambda_mu) || !is_finite_f64(cfg->lambda_u) ||
      !is_finite_f64(cfg->lambda_v))
    return STATUS_ERR_INVALID_CONFIG;
  if (!(cfg->lambda_mu > 0.0) || !(cfg->lambda_u > 0.0) || !(cfg->lambda_v > 0.0))
    return STATUS_ERR_INVALID_CONFIG;
  if (cfg->n_thresh < 1 || cfg->advance_small < 0 || cfg->advance_large < 0 ||
      cfg->flag_zero_count < 1 || cfg->rubric_max < 1 || cfg->rubric_max > INT32_MAX / 2)
    return STATUS_ERR_INVALID_CONFIG;
  return STATUS_OK;
}

/**
 * @brief Validate dimensions, non-null pointers, finite `theta`, and non-negative
 *        challenge entrant totals for challenge_blup().
 *
 * @param data Input BLUP data.
 * @param out  Output BLUP result struct.
 * @return `STATUS_OK` or `STATUS_ERR_INVALID_ARG`.
 */
static int32_t blup_validate_data_and_output(const blup_data *data, const blup_result *out) {
  if (data == nullptr || out == nullptr) return STATUS_ERR_INVALID_ARG;
  const int32_t n = data->n_projects, nj = data->n_judges, nc = data->n_challenges;
  const int32_t ne = data->n_entrants, no = data->n_observations;
  if (!blup_dimensions_valid(n, nj, nc, ne, no)) return STATUS_ERR_INVALID_ARG;
  if (ne > 0 && (!data->entrant_challenge || !data->entrant_project))
    return STATUS_ERR_INVALID_ARG;
  if (no > 0 && (!data->obs_judge || !data->obs_challenge || !data->obs_project ||
                 !data->obs_integration || !data->obs_execution))
    return STATUS_ERR_INVALID_ARG;
  if (nc > 0 && !data->challenge_total_entrants) return STATUS_ERR_INVALID_ARG;
  if (nc > 0 && (!out->mu || !out->advance_count)) return STATUS_ERR_INVALID_ARG;
  if (!out->challenge_offsets) return STATUS_ERR_INVALID_ARG;
  if (nj > 0 && !out->u) return STATUS_ERR_INVALID_ARG;
  if (ne > 0 && (!out->v || !out->mean_execution || !out->obs_count ||
                 !out->zero_integration_judges || !out->flagged || !out->rank || !out->advanced ||
                 !out->order))
    return STATUS_ERR_INVALID_ARG;
  if (data->theta) {
    for (int32_t p = 0; p < n; ++p) {
      if (!is_finite_f64(data->theta[p])) return STATUS_ERR_INVALID_ARG;
    }
  }
  for (int32_t c = 0; c < nc; ++c) {
    if (data->challenge_total_entrants[c] < 0) return STATUS_ERR_INVALID_ARG;
  }
  return STATUS_OK;
}

/**
 * @brief Comparator context for challenge entrant ranking.
 */
typedef struct entrant_sort_ctx {
  const blup_data *data;
  const blup_result *out;
} entrant_sort_ctx;

/**
 * @brief Order two entrants within the same challenge.
 *
 * Ranks visited entrants before unvisited entrants, then by BLUP merit `v`
 * descending (1e-9 tie tolerance), mean execution descending (1e-12 tie tolerance),
 * track `theta` descending (1e-12 tie tolerance), and project index ascending.
 *
 * @param a    First entrant index.
 * @param b    Second entrant index.
 * @param vctx Pointer to entrant_sort_ctx.
 * @return Negative if `a` ranks ahead of `b`, positive if `b` ranks ahead of `a`, 0 if equal.
 */
static int compare_challenge_entrants(int32_t a, int32_t b, const void *vctx) {
  const entrant_sort_ctx *c = vctx;
  const blup_result *o = c->out;
  /* Visited entrants always rank ahead of unvisited entrants (even if their BLUP merit v < 0). */
  const bool va = o->obs_count[a] > 0, vb = o->obs_count[b] > 0;
  if (va != vb) return va ? -1 : 1;
  /* Tie tolerances absorb Cholesky/division rounding noise so secondary tie-breakers fire reliably. */
  const double dv = o->v[a] - o->v[b];
  if (fabs(dv) > 1e-9) return dv > 0.0 ? -1 : 1;
  const double dx = o->mean_execution[a] - o->mean_execution[b];
  if (fabs(dx) > 1e-12) return dx > 0.0 ? -1 : 1;
  const int32_t pa = c->data->entrant_project[a], pb = c->data->entrant_project[b];
  if (c->data->theta) {
    const double dt = c->data->theta[pa] - c->data->theta[pb];
    if (fabs(dt) > 1e-12) return dt > 0.0 ? -1 : 1;
  }
  return pa < pb ? -1 : (pa > pb ? 1 : 0);
}

/**
 * @brief Solve room-pooled challenge BLUP ridge regression, rank entrants,
 *        apply size-adaptive advancement, and compute disqualification flags.
 *
 * @param data          Room challenge entrants and rubric observations.
 * @param config        BLUP ridge penalties, advancement thresholds, and flag rules.
 * @param[out] out      Caller-allocated result struct and output arrays.
 * @param scratch       8-byte aligned caller-provided scratch buffer.
 * @param scratch_bytes Size of `scratch` in bytes.
 * @return A ::status_code value (`STATUS_OK` on success).
 */
int32_t challenge_blup(const blup_data *data, const blup_config *config, blup_result *out,
                       void *scratch, size_t scratch_bytes) {
  int32_t st = blup_validate_config(config);
  if (st != STATUS_OK) return st;
  st = blup_validate_data_and_output(data, out);
  if (st != STATUS_OK) return st;
  const int32_t n = data->n_projects, nj = data->n_judges, nc = data->n_challenges;
  const int32_t ne = data->n_entrants, no = data->n_observations;

  const size_t required = challenge_blup_scratch_bytes(n, nj, nc, ne, no);
  if (required == SIZE_MAX) return STATUS_ERR_SIZE_OVERFLOW;
  st = validate_scratch_buffer(scratch, scratch_bytes, required);
  if (st != STATUS_OK) return st;

  scratch_arena arena;
  blup_scratch mem;
  scratch_arena_init(&arena, scratch);
  blup_scratch_layout(&arena, n, nj, nc, ne, no, &mem);

  /* 1. Build dense (challenge, project) -> entrant lookup table and reject duplicates. */
  const size_t cn = (size_t)nc * (size_t)n;
  for (size_t i = 0; i < cn; ++i) mem.pair_to_entrant[i] = -1;
  for (int32_t e = 0; e < ne; ++e) {
    const int32_t c = data->entrant_challenge[e], p = data->entrant_project[e];
    if (c < 0 || c >= nc || p < 0 || p >= n) return STATUS_ERR_INVALID_ARG;
    int32_t *slot = &mem.pair_to_entrant[(size_t)c * (size_t)n + (size_t)p];
    if (*slot >= 0) return STATUS_ERR_INVALID_ARG;
    *slot = e;
  }

  /* 2. Validate rubric observations, map each to its entrant, tally counts/execution sums,
   *    and mark challenges that have at least one observation. */
  for (int32_t e = 0; e < ne; ++e) {
    out->obs_count[e] = 0;
    out->mean_execution[e] = 0.0;
    out->zero_integration_judges[e] = 0;
  }
  for (int32_t c = 0; c < nc; ++c) mem.mu_index[c] = -1;
  for (int32_t o = 0; o < no; ++o) {
    const int32_t j = data->obs_judge[o], c = data->obs_challenge[o], p = data->obs_project[o];
    const int32_t iv = data->obs_integration[o], xv = data->obs_execution[o];
    if (j < 0 || j >= nj || c < 0 || c >= nc || p < 0 || p >= n) return STATUS_ERR_INVALID_ARG;
    if (iv < 0 || iv > config->rubric_max || xv < 0 || xv > config->rubric_max)
      return STATUS_ERR_INVALID_ARG;
    const int32_t e = mem.pair_to_entrant[(size_t)c * (size_t)n + (size_t)p];
    if (e < 0) return STATUS_ERR_INVALID_ARG;
    mem.obs_entrant[o] = e;
    out->obs_count[e] += 1;
    out->mean_execution[e] += (double)xv;
    mem.mu_index[c] = 0;
  }

  /* 3. Pack active unknowns as x = [mu_active; u (all J judges); v_active].
   *    Inactive challenges and unvisited entrants are omitted (their ridge solution is 0). */
  int32_t n_mu = 0;
  for (int32_t c = 0; c < nc; ++c) mem.mu_index[c] = (mem.mu_index[c] == 0) ? n_mu++ : -1;
  const int32_t u0 = n_mu, v0 = n_mu + nj;
  int32_t n_v = 0;
  for (int32_t e = 0; e < ne; ++e) mem.v_index[e] = out->obs_count[e] > 0 ? v0 + n_v++ : -1;
  const int32_t dim = v0 + n_v;
  const size_t sd = (size_t)dim;

  /* 4. Accumulate normal equations (A^T A + P) x = A^T y directly from observations:
   *    each observation row has 1s at (mu_c, u_j, v_cp) and response y = integration + execution. */
  for (size_t i = 0; i < sd * sd; ++i) mem.normal_matrix[i] = 0.0;
  for (int32_t i = 0; i < dim; ++i) mem.rhs[i] = 0.0;
  for (int32_t o = 0; o < no; ++o) {
    const int32_t e = mem.obs_entrant[o];
    const int32_t idx[3] = {mem.mu_index[data->obs_challenge[o]], u0 + data->obs_judge[o],
                            mem.v_index[e]};
    const double y = (double)data->obs_integration[o] + (double)data->obs_execution[o];
    for (int r = 0; r < 3; ++r) {
      mem.rhs[idx[r]] += y;
      for (int s = 0; s < 3; ++s) mem.normal_matrix[(size_t)idx[r] * sd + (size_t)idx[s]] += 1.0;
    }
  }
  /* Add diagonal ridge penalties P = diag(lambda_mu, lambda_u, lambda_v) and solve via Cholesky. */
  for (int32_t i = 0; i < dim; ++i) {
    const double pen = i < u0 ? config->lambda_mu : (i < v0 ? config->lambda_u : config->lambda_v);
    mem.normal_matrix[(size_t)i * sd + (size_t)i] += pen;
  }
  if (!cholesky_decompose(mem.normal_matrix, dim)) return STATUS_ERR_CHOLESKY_FAILED;
  forward_substitute(mem.normal_matrix, dim, mem.rhs);
  backward_substitute(mem.normal_matrix, dim, mem.rhs);
  for (int32_t i = 0; i < dim; ++i) {
    if (!is_finite_f64(mem.rhs[i])) return STATUS_ERR_NUMERICAL;
  }

  /* 5. Scatter fitted (mu, u, v) back to full-length output arrays and finalize mean_execution. */
  for (int32_t c = 0; c < nc; ++c)
    out->mu[c] = mem.mu_index[c] >= 0 ? mem.rhs[mem.mu_index[c]] : 0.0;
  for (int32_t j = 0; j < nj; ++j) out->u[j] = mem.rhs[u0 + j];
  for (int32_t e = 0; e < ne; ++e) {
    out->v[e] = mem.v_index[e] >= 0 ? mem.rhs[mem.v_index[e]] : 0.0;
    if (out->obs_count[e] > 0) out->mean_execution[e] /= (double)out->obs_count[e];
  }
  out->n_active_challenges = n_mu;
  out->n_active_entrants = n_v;

  /* 6. Disqualification flags: bucket observations by entrant (CSR) and use judge_stamp[j] = e
   *    to count distinct judges who gave integration == 0 without resetting the array per entrant. */
  for (int32_t e = 0; e <= ne; ++e) mem.entrant_obs_offsets[e] = 0;
  for (int32_t o = 0; o < no; ++o) mem.entrant_obs_offsets[mem.obs_entrant[o] + 1] += 1;
  for (int32_t e = 0; e < ne; ++e) mem.entrant_obs_offsets[e + 1] += mem.entrant_obs_offsets[e];
  for (int32_t o = 0; o < no; ++o)
    mem.entrant_obs_indices[mem.entrant_obs_offsets[mem.obs_entrant[o]]++] = o;
  for (int32_t e = ne; e > 0; --e) mem.entrant_obs_offsets[e] = mem.entrant_obs_offsets[e - 1];
  mem.entrant_obs_offsets[0] = 0;
  for (int32_t j = 0; j < nj; ++j) mem.judge_stamp[j] = -1;
  for (int32_t e = 0; e < ne; ++e) {
    int32_t zeros = 0;
    for (int32_t i = mem.entrant_obs_offsets[e]; i < mem.entrant_obs_offsets[e + 1]; ++i) {
      const int32_t o = mem.entrant_obs_indices[i];
      const int32_t j = data->obs_judge[o];
      if (data->obs_integration[o] == 0 && mem.judge_stamp[j] != e) {
        mem.judge_stamp[j] = e;
        ++zeros;
      }
    }
    out->zero_integration_judges[e] = zeros;
    out->flagged[e] = zeros >= config->flag_zero_count ? 1 : 0;
  }

  /* 7. Group entrants by challenge (counting-sort CSR), sort each challenge's slice by
   *    compare_challenge_entrants, and apply size-adaptive advancement (n_thresh cutoff). */
  for (int32_t c = 0; c <= nc; ++c) out->challenge_offsets[c] = 0;
  for (int32_t e = 0; e < ne; ++e) out->challenge_offsets[data->entrant_challenge[e] + 1] += 1;
  for (int32_t c = 0; c < nc; ++c) out->challenge_offsets[c + 1] += out->challenge_offsets[c];
  for (int32_t e = 0; e < ne; ++e)
    out->order[out->challenge_offsets[data->entrant_challenge[e]]++] = e;
  for (int32_t c = nc; c > 0; --c) out->challenge_offsets[c] = out->challenge_offsets[c - 1];
  out->challenge_offsets[0] = 0;

  const entrant_sort_ctx rc = {.data = data, .out = out};
  for (int32_t c = 0; c < nc; ++c) {
    const int32_t lo = out->challenge_offsets[c], hi = out->challenge_offsets[c + 1];
    const int32_t cnt = hi - lo;
    merge_sort_indices(out->order + lo, mem.sort_tmp, cnt, compare_challenge_entrants, &rc);
    const int32_t a_c = data->challenge_total_entrants[c] >= config->n_thresh
                            ? config->advance_large
                            : config->advance_small;
    out->advance_count[c] = min_i32(a_c, cnt);
    for (int32_t i = 0; i < cnt; ++i) {
      const int32_t e = out->order[lo + i];
      out->rank[e] = i + 1;
      out->advanced[e] = (i < out->advance_count[c]) ? 1 : 0;
    }
  }
  return STATUS_OK;
}
