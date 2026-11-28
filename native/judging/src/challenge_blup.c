/*
 * challenge_blup.c — Algorithm 4: room-pooled challenge BLUP (Section 6).
 *
 * Unknowns x = [mu_c (active challenges, ascending c);
 *               u_j  (all J judges);
 *               v_e  (active entrants, ascending entrant index)].
 * Each observation (j, c, p) is a design row with ones at (mu_c, u_j, v_cp);
 * M = A^T A + P and b = A^T y are accumulated directly from the observations
 * (A is never materialised) and solved with a dense Cholesky factorization.
 */
#include "internal.h"

void judging_blup_config_default(judging_blup_config *out) {
  if (out == nullptr) return;
  *out = (judging_blup_config){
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

/* ---------------------------------------------------------------------------
 * Scratch layout
 * ------------------------------------------------------------------------- */
typedef struct blup_mem {
  int32_t *entrant_of;   /* [C * N] (c, p) -> entrant index or -1 */
  int32_t *obs_entrant;  /* [O] */
  int32_t *mu_index;     /* [C] challenge -> unknown index or -1 */
  int32_t *v_index;      /* [E] entrant -> unknown index or -1 */
  int32_t *bucket_off;   /* [E + 1] observations grouped by entrant (CSR) */
  int32_t *bucket_obs;   /* [O] */
  int32_t *judge_stamp;  /* [J] */
  int32_t *sort_tmp;     /* [E] */
  double *rhs;           /* [C + J + E] */
  double *mat;           /* [(C + J + E)^2] */
} blup_mem;

static void blup_layout(jg_arena *a, int32_t n, int32_t nj, int32_t nc, int32_t ne, int32_t no,
                        blup_mem *m) {
  size_t cn = 0, nmax2 = 0;
  const int64_t nmax = (int64_t)nc + (int64_t)nj + (int64_t)ne;
  if (!jg_mul_size(nc, n, &cn) || !jg_mul_size(nmax, nmax, &nmax2) || nmax > INT32_MAX)
    a->overflow = true;
  m->entrant_of = jg_arena_alloc(a, cn, sizeof(int32_t));
  m->obs_entrant = jg_arena_alloc(a, (size_t)no, sizeof(int32_t));
  m->mu_index = jg_arena_alloc(a, (size_t)nc, sizeof(int32_t));
  m->v_index = jg_arena_alloc(a, (size_t)ne, sizeof(int32_t));
  m->bucket_off = jg_arena_alloc(a, (size_t)ne + 1u, sizeof(int32_t));
  m->bucket_obs = jg_arena_alloc(a, (size_t)no, sizeof(int32_t));
  m->judge_stamp = jg_arena_alloc(a, (size_t)nj, sizeof(int32_t));
  m->sort_tmp = jg_arena_alloc(a, (size_t)ne, sizeof(int32_t));
  m->rhs = jg_arena_alloc(a, (size_t)nmax, sizeof(double));
  m->mat = jg_arena_alloc(a, nmax2, sizeof(double));
}

static bool blup_dims_ok(int32_t n, int32_t nj, int32_t nc, int32_t ne, int32_t no) {
  return n >= 0 && nj >= 0 && nc >= 0 && ne >= 0 && no >= 0 && ne < INT32_MAX && nc < INT32_MAX;
}

size_t judging_challenge_blup_scratch_bytes(int32_t n_projects, int32_t n_judges,
                                            int32_t n_challenges, int32_t n_entrants,
                                            int32_t n_observations) {
  if (!blup_dims_ok(n_projects, n_judges, n_challenges, n_entrants, n_observations))
    return SIZE_MAX;
  jg_arena a;
  blup_mem m;
  jg_arena_init(&a, nullptr);
  blup_layout(&a, n_projects, n_judges, n_challenges, n_entrants, n_observations, &m);
  return a.overflow ? SIZE_MAX : a.used;
}

/* ---------------------------------------------------------------------------
 * Validation
 * ------------------------------------------------------------------------- */
static int32_t blup_check_config(const judging_blup_config *c) {
  if (c == nullptr) return JUDGING_ERR_INVALID_ARG;
  if (!jg_isfinite(c->lambda_mu) || !jg_isfinite(c->lambda_u) || !jg_isfinite(c->lambda_v))
    return JUDGING_ERR_INVALID_CONFIG;
  if (!(c->lambda_mu > 0.0) || !(c->lambda_u > 0.0) || !(c->lambda_v > 0.0))
    return JUDGING_ERR_INVALID_CONFIG;
  if (c->n_thresh < 1 || c->advance_small < 0 || c->advance_large < 0 ||
      c->flag_zero_count < 1 || c->rubric_max < 1 || c->rubric_max > INT32_MAX / 2)
    return JUDGING_ERR_INVALID_CONFIG;
  return JUDGING_OK;
}

static int32_t blup_check_shape(const judging_blup_data *d, const judging_blup_result *o) {
  if (d == nullptr || o == nullptr) return JUDGING_ERR_INVALID_ARG;
  const int32_t n = d->n_projects, nj = d->n_judges, nc = d->n_challenges;
  const int32_t ne = d->n_entrants, no = d->n_observations;
  if (!blup_dims_ok(n, nj, nc, ne, no)) return JUDGING_ERR_INVALID_ARG;
  if (ne > 0 && (!d->entrant_challenge || !d->entrant_project)) return JUDGING_ERR_INVALID_ARG;
  if (no > 0 && (!d->obs_judge || !d->obs_challenge || !d->obs_project || !d->obs_integration ||
                 !d->obs_execution))
    return JUDGING_ERR_INVALID_ARG;
  if (nc > 0 && !d->challenge_total_entrants) return JUDGING_ERR_INVALID_ARG;
  if (nc > 0 && (!o->mu || !o->advance_count)) return JUDGING_ERR_INVALID_ARG;
  if (!o->challenge_offsets) return JUDGING_ERR_INVALID_ARG; /* length C + 1 >= 1 */
  if (nj > 0 && !o->u) return JUDGING_ERR_INVALID_ARG;
  if (ne > 0 && (!o->v || !o->mean_execution || !o->obs_count || !o->zero_integration_judges ||
                 !o->flagged || !o->rank || !o->advanced || !o->order))
    return JUDGING_ERR_INVALID_ARG;
  if (d->theta) {
    for (int32_t p = 0; p < n; ++p) {
      if (!jg_isfinite(d->theta[p])) return JUDGING_ERR_INVALID_ARG;
    }
  }
  for (int32_t c = 0; c < nc; ++c) {
    if (d->challenge_total_entrants[c] < 0) return JUDGING_ERR_INVALID_ARG;
  }
  return JUDGING_OK;
}

/* ---------------------------------------------------------------------------
 * Ranking comparator: visited first, v desc, mean X desc, theta desc, p asc.
 * ------------------------------------------------------------------------- */
typedef struct rank_ctx {
  const judging_blup_data *d;
  const judging_blup_result *o;
} rank_ctx;

static int rank_cmp(int32_t a, int32_t b, const void *vctx) {
  const rank_ctx *c = vctx;
  const judging_blup_result *o = c->o;
  const bool va = o->obs_count[a] > 0, vb = o->obs_count[b] > 0;
  if (va != vb) return va ? -1 : 1;
  /* Small tie tolerances absorb Cholesky / division ULP noise on mathematically
   * identical entrants so downstream tie-breakers (mean X, theta) fire reliably. */
  const double dv = o->v[a] - o->v[b];
  if (fabs(dv) > 1e-9) return dv > 0.0 ? -1 : 1;
  const double dx = o->mean_execution[a] - o->mean_execution[b];
  if (fabs(dx) > 1e-12) return dx > 0.0 ? -1 : 1;
  const int32_t pa = c->d->entrant_project[a], pb = c->d->entrant_project[b];
  if (c->d->theta) {
    const double dt = c->d->theta[pa] - c->d->theta[pb];
    if (fabs(dt) > 1e-12) return dt > 0.0 ? -1 : 1;
  }
  return pa < pb ? -1 : (pa > pb ? 1 : 0);
}

/* ---------------------------------------------------------------------------
 * Driver
 * ------------------------------------------------------------------------- */
int32_t judging_challenge_blup(const judging_blup_data *data, const judging_blup_config *config,
                               judging_blup_result *out, void *scratch, size_t scratch_bytes) {
  int32_t st = blup_check_config(config);
  if (st != JUDGING_OK) return st;
  st = blup_check_shape(data, out);
  if (st != JUDGING_OK) return st;
  const int32_t n = data->n_projects, nj = data->n_judges, nc = data->n_challenges;
  const int32_t ne = data->n_entrants, no = data->n_observations;

  const size_t required = judging_challenge_blup_scratch_bytes(n, nj, nc, ne, no);
  if (required == SIZE_MAX) return JUDGING_ERR_SIZE_OVERFLOW;
  st = jg_check_scratch(scratch, scratch_bytes, required);
  if (st != JUDGING_OK) return st;

  jg_arena a;
  blup_mem m;
  jg_arena_init(&a, scratch);
  blup_layout(&a, n, nj, nc, ne, no, &m);

  /* Entrant table: distinct (c, p) pairs with valid indices. */
  const size_t cn = (size_t)nc * (size_t)n;
  for (size_t i = 0; i < cn; ++i) m.entrant_of[i] = -1;
  for (int32_t e = 0; e < ne; ++e) {
    const int32_t c = data->entrant_challenge[e], p = data->entrant_project[e];
    if (c < 0 || c >= nc || p < 0 || p >= n) return JUDGING_ERR_INVALID_ARG;
    int32_t *slot = &m.entrant_of[(size_t)c * (size_t)n + (size_t)p];
    if (*slot >= 0) return JUDGING_ERR_INVALID_ARG;
    *slot = e;
  }

  /* Observations: valid indices, known entrant, rubric range; tallies. */
  for (int32_t e = 0; e < ne; ++e) {
    out->obs_count[e] = 0;
    out->mean_execution[e] = 0.0;
    out->zero_integration_judges[e] = 0;
  }
  for (int32_t c = 0; c < nc; ++c) m.mu_index[c] = -1;
  for (int32_t o = 0; o < no; ++o) {
    const int32_t j = data->obs_judge[o], c = data->obs_challenge[o], p = data->obs_project[o];
    const int32_t iv = data->obs_integration[o], xv = data->obs_execution[o];
    if (j < 0 || j >= nj || c < 0 || c >= nc || p < 0 || p >= n) return JUDGING_ERR_INVALID_ARG;
    if (iv < 0 || iv > config->rubric_max || xv < 0 || xv > config->rubric_max)
      return JUDGING_ERR_INVALID_ARG;
    const int32_t e = m.entrant_of[(size_t)c * (size_t)n + (size_t)p];
    if (e < 0) return JUDGING_ERR_INVALID_ARG;
    m.obs_entrant[o] = e;
    out->obs_count[e] += 1;
    out->mean_execution[e] += (double)xv;
    m.mu_index[c] = 0; /* mark active */
  }

  /* Unknown indexing: [mu_active | u (J) | v_active]. */
  int32_t n_mu = 0;
  for (int32_t c = 0; c < nc; ++c) m.mu_index[c] = (m.mu_index[c] == 0) ? n_mu++ : -1;
  const int32_t u0 = n_mu, v0 = n_mu + nj;
  int32_t n_v = 0;
  for (int32_t e = 0; e < ne; ++e) m.v_index[e] = out->obs_count[e] > 0 ? v0 + n_v++ : -1;
  const int32_t dim = v0 + n_v;
  const size_t sd = (size_t)dim;

  /* Normal equations M = A^T A + P, b = A^T y (both triangles). */
  for (size_t i = 0; i < sd * sd; ++i) m.mat[i] = 0.0;
  for (int32_t i = 0; i < dim; ++i) m.rhs[i] = 0.0;
  for (int32_t o = 0; o < no; ++o) {
    const int32_t e = m.obs_entrant[o];
    const int32_t idx[3] = {m.mu_index[data->obs_challenge[o]], u0 + data->obs_judge[o],
                            m.v_index[e]};
    const double y = (double)data->obs_integration[o] + (double)data->obs_execution[o];
    for (int r = 0; r < 3; ++r) {
      m.rhs[idx[r]] += y;
      for (int s = 0; s < 3; ++s) m.mat[(size_t)idx[r] * sd + (size_t)idx[s]] += 1.0;
    }
  }
  for (int32_t i = 0; i < dim; ++i) {
    const double pen = i < u0 ? config->lambda_mu : (i < v0 ? config->lambda_u : config->lambda_v);
    m.mat[(size_t)i * sd + (size_t)i] += pen;
  }
  if (!jg_cholesky(m.mat, dim)) return JUDGING_ERR_CHOLESKY_FAILED;
  jg_forward_subst(m.mat, dim, m.rhs);
  jg_backward_subst(m.mat, dim, m.rhs);
  for (int32_t i = 0; i < dim; ++i) {
    if (!jg_isfinite(m.rhs[i])) return JUDGING_ERR_NUMERICAL;
  }

  /* Scatter the solution. */
  for (int32_t c = 0; c < nc; ++c) out->mu[c] = m.mu_index[c] >= 0 ? m.rhs[m.mu_index[c]] : 0.0;
  for (int32_t j = 0; j < nj; ++j) out->u[j] = m.rhs[u0 + j];
  for (int32_t e = 0; e < ne; ++e) {
    out->v[e] = m.v_index[e] >= 0 ? m.rhs[m.v_index[e]] : 0.0;
    if (out->obs_count[e] > 0) out->mean_execution[e] /= (double)out->obs_count[e];
  }
  out->n_active_challenges = n_mu;
  out->n_active_entrants = n_v;

  /* Integrity flags: distinct judges with I == 0, via per-entrant buckets. */
  for (int32_t e = 0; e <= ne; ++e) m.bucket_off[e] = 0;
  for (int32_t o = 0; o < no; ++o) m.bucket_off[m.obs_entrant[o] + 1] += 1;
  for (int32_t e = 0; e < ne; ++e) m.bucket_off[e + 1] += m.bucket_off[e];
  for (int32_t o = 0; o < no; ++o) m.bucket_obs[m.bucket_off[m.obs_entrant[o]]++] = o;
  for (int32_t e = ne; e > 0; --e) m.bucket_off[e] = m.bucket_off[e - 1];
  m.bucket_off[0] = 0;
  for (int32_t j = 0; j < nj; ++j) m.judge_stamp[j] = -1;
  for (int32_t e = 0; e < ne; ++e) {
    int32_t zeros = 0;
    for (int32_t i = m.bucket_off[e]; i < m.bucket_off[e + 1]; ++i) {
      const int32_t o = m.bucket_obs[i];
      const int32_t j = data->obs_judge[o];
      if (data->obs_integration[o] == 0 && m.judge_stamp[j] != e) {
        m.judge_stamp[j] = e;
        ++zeros;
      }
    }
    out->zero_integration_judges[e] = zeros;
    out->flagged[e] = zeros >= config->flag_zero_count ? 1 : 0;
  }

  /* Group entrants by challenge (stable counting sort), then rank each group. */
  for (int32_t c = 0; c <= nc; ++c) out->challenge_offsets[c] = 0;
  for (int32_t e = 0; e < ne; ++e) out->challenge_offsets[data->entrant_challenge[e] + 1] += 1;
  for (int32_t c = 0; c < nc; ++c) out->challenge_offsets[c + 1] += out->challenge_offsets[c];
  for (int32_t e = 0; e < ne; ++e) out->order[out->challenge_offsets[data->entrant_challenge[e]]++] = e;
  for (int32_t c = nc; c > 0; --c) out->challenge_offsets[c] = out->challenge_offsets[c - 1];
  out->challenge_offsets[0] = 0;

  const rank_ctx rc = {.d = data, .o = out};
  for (int32_t c = 0; c < nc; ++c) {
    const int32_t lo = out->challenge_offsets[c], hi = out->challenge_offsets[c + 1];
    const int32_t cnt = hi - lo;
    jg_sort_indices(out->order + lo, m.sort_tmp, cnt, rank_cmp, &rc);
    const int32_t a_c = data->challenge_total_entrants[c] >= config->n_thresh
                            ? config->advance_large
                            : config->advance_small;
    out->advance_count[c] = jg_imin(a_c, cnt);
    for (int32_t i = 0; i < cnt; ++i) {
      const int32_t e = out->order[lo + i];
      out->rank[e] = i + 1;
      out->advanced[e] = (i < out->advance_count[c]) ? 1 : 0;
    }
  }
  return JUDGING_OK;
}
