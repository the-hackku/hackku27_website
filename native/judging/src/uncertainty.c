/*
 * uncertainty.c — Algorithm 2: judge-clustered variance inflation (phi),
 * tempered Laplace covariance, Monte Carlo Top-K probabilities and the
 * adaptive finalist shortlist (Section 4 of the specification).
 *
 * Efficient evaluation of phi
 * ---------------------------
 * H_j is supported on the small index set S_j (beta0, the judge's comparison
 * endpoints and, with a podium, V_j). With B_j = L^{-1}[:, S_j] (columns of
 * L^{-1}) and the local block Hs = H_j[S_j, S_j]:
 *     M_j = B_j Hs B_j^T,      G = B_j^T B_j,      W = B_j^T D B_j,
 *     ||L^{-1} g_j||^2 = gs^T G gs,
 *     tr(M_j)          = tr(Hs G),
 *     ||M_j||_F^2      = tr(Hs G Hs G),
 *     tr(M_j^2 D)      = tr(Hs G Hs W),
 * so the trace identity tr(M_j) - 2||M_j||_F^2 + tr(M_j^2 D) costs O(P^2 s_j)
 * per judge instead of O(P^3). D = sum_j M_j = L^{-1} H_data L^{-T} is formed
 * as I - L^{-1} Lambda L^{-T} (exact, since H = H_data + Lambda = L L^T).
 */
#include "internal.h"

void judging_uncertainty_config_default(judging_uncertainty_config *out) {
  if (out == nullptr) return;
  *out = (judging_uncertainty_config){
      .phi_max = 2.5,
      .eps_den = 1e-12,
      .capture_threshold = 0.95,
      .mc_draws = 4000,
      .k_top = 3,
      .shortlist_min = 4,
      .shortlist_max = 5,
  };
}

/* ---------------------------------------------------------------------------
 * Scratch layout
 * ------------------------------------------------------------------------- */
typedef struct unc_mem {
  jg_track_ctx_mem ctx;
  double *grad;      /* [P]     unused score sink while assembling H_data */
  double *hdata;     /* [P * P] H_data = sum_j H_j */
  double *lfac;      /* [P * P] L, then D*B_j (P x s), then L_temp */
  double *linv;      /* [P * P] L^{-1}, then L_temp^{-1} */
  double *dmat;      /* [P * P] D */
  int32_t *loc;      /* [P]     global -> local support index (-1 = absent) */
  int32_t *support;  /* [P]     local -> global */
  double *gs;        /* [P]     local score */
  double *hs;        /* [P * P] local information block (s x s) */
  double *gmat;      /* [P * P] G (s x s) */
  double *wmat;      /* [P * P] W (s x s) */
  double *xmat;      /* [P * P] X = Hs G */
  double *ymat;      /* [P * P] Y = Hs W */
  double *z;         /* [P]     Monte Carlo draw / delta */
  int32_t *best_idx; /* [N]     running Top-K */
  double *best_val;  /* [N] */
  int32_t *sort_tmp; /* [N] */
} unc_mem;

static void unc_layout(jg_arena *a, int32_t n, int32_t j, int32_t k, unc_mem *m) {
  const size_t p = (size_t)n + 1u;
  size_t pp = 0;
  if (!jg_mul_size((int64_t)p, (int64_t)p, &pp)) a->overflow = true;
  jg_track_ctx_layout(a, n, j, k, &m->ctx);
  m->grad = jg_arena_alloc(a, p, sizeof(double));
  m->hdata = jg_arena_alloc(a, pp, sizeof(double));
  m->lfac = jg_arena_alloc(a, pp, sizeof(double));
  m->linv = jg_arena_alloc(a, pp, sizeof(double));
  m->dmat = jg_arena_alloc(a, pp, sizeof(double));
  m->loc = jg_arena_alloc(a, p, sizeof(int32_t));
  m->support = jg_arena_alloc(a, p, sizeof(int32_t));
  m->gs = jg_arena_alloc(a, p, sizeof(double));
  m->hs = jg_arena_alloc(a, pp, sizeof(double));
  m->gmat = jg_arena_alloc(a, pp, sizeof(double));
  m->wmat = jg_arena_alloc(a, pp, sizeof(double));
  m->xmat = jg_arena_alloc(a, pp, sizeof(double));
  m->ymat = jg_arena_alloc(a, pp, sizeof(double));
  m->z = jg_arena_alloc(a, p, sizeof(double));
  m->best_idx = jg_arena_alloc(a, (size_t)n, sizeof(int32_t));
  m->best_val = jg_arena_alloc(a, (size_t)n, sizeof(double));
  m->sort_tmp = jg_arena_alloc(a, (size_t)n, sizeof(int32_t));
}

size_t judging_track_uncertainty_scratch_bytes(int32_t n_projects, int32_t n_judges,
                                               int32_t n_comparisons) {
  if (n_projects < 0 || n_judges < 0 || n_comparisons < 0 || n_projects == INT32_MAX)
    return SIZE_MAX;
  jg_arena a;
  unc_mem m;
  jg_arena_init(&a, nullptr);
  unc_layout(&a, n_projects, n_judges, n_comparisons, &m);
  return a.overflow ? SIZE_MAX : a.used;
}

/* ---------------------------------------------------------------------------
 * Helpers
 * ------------------------------------------------------------------------- */
static int32_t unc_check_config(const judging_uncertainty_config *c) {
  if (c == nullptr) return JUDGING_ERR_INVALID_ARG;
  if (!jg_isfinite(c->phi_max) || !jg_isfinite(c->eps_den) || !jg_isfinite(c->capture_threshold))
    return JUDGING_ERR_INVALID_CONFIG;
  if (!(c->phi_max >= 1.0) || !(c->eps_den >= 0.0) || !(c->capture_threshold > 0.0) ||
      !(c->capture_threshold <= 1.0))
    return JUDGING_ERR_INVALID_CONFIG;
  if (c->mc_draws < 1 || c->k_top < 1 || c->shortlist_min < 1 ||
      c->shortlist_max < c->shortlist_min)
    return JUDGING_ERR_INVALID_CONFIG;
  return JUDGING_OK;
}

static int32_t unc_check_fit(const judging_track_fit_result *fit, int32_t n, int32_t nj) {
  if (fit == nullptr) return JUDGING_ERR_INVALID_ARG;
  if ((n > 0 && fit->theta == nullptr) || (nj > 0 && (fit->gamma == nullptr || fit->tau == nullptr)))
    return JUDGING_ERR_INVALID_ARG;
  if (!jg_isfinite(fit->beta0)) return JUDGING_ERR_INVALID_ARG;
  for (int32_t p = 0; p < n; ++p) {
    if (!jg_isfinite(fit->theta[p])) return JUDGING_ERR_INVALID_ARG;
  }
  for (int32_t j = 0; j < nj; ++j) {
    const double g = fit->gamma[j], t = fit->tau[j];
    if (!(g >= 0.0 && g <= 1.0) || !(t > 0.0) || !jg_isfinite(t)) return JUDGING_ERR_INVALID_ARG;
  }
  return JUDGING_OK;
}

/** out = hdata * scale + Lambda (row-major P x P). */
static void form_precision(const double *hdata, double scale, double lambda, double lambda_beta,
                           int32_t p, double *out) {
  const size_t pp = (size_t)p * (size_t)p;
  for (size_t i = 0; i < pp; ++i) out[i] = hdata[i] * scale;
  for (int32_t i = 0; i < p; ++i)
    out[(size_t)i * (size_t)p + (size_t)i] += (i == p - 1) ? lambda_beta : lambda;
}

typedef struct order_ctx {
  const double *q;
  const double *theta;
} order_ctx;

static int order_cmp(int32_t a, int32_t b, const void *vctx) {
  const order_ctx *c = vctx;
  if (c->q[a] != c->q[b]) return c->q[a] > c->q[b] ? -1 : 1;
  if (c->theta[a] != c->theta[b]) return c->theta[a] > c->theta[b] ? -1 : 1;
  return a < b ? -1 : (a > b ? 1 : 0);
}

/**
 * Clustered variance inflation (Algorithm 2, step 2). Requires m->lfac = L
 * (Cholesky of H_data + Lambda). Clobbers lfac and linv.
 */
static int32_t compute_phi_terms(const jg_track_ctx *c, const judging_track_fit_result *fit,
                                 const unc_mem *m, double *num_out, double *den_out) {
  const judging_track_config *cfg = c->cfg;
  const int32_t p = c->p;
  const size_t sp = (size_t)p;
  double *linv = m->linv, *dm = m->dmat;

  jg_lower_inverse(m->lfac, p, linv);

  /* D = I - L^{-1} Lambda L^{-T}; L^{-1} lower so the sum runs to min(a, b). */
  for (int32_t a = 0; a < p; ++a) {
    for (int32_t b = 0; b <= a; ++b) {
      double s = 0.0;
      for (int32_t r = 0; r <= b; ++r) {
        const double lam = (r == p - 1) ? cfg->lambda_beta : cfg->lambda;
        s += linv[(size_t)a * sp + (size_t)r] * lam * linv[(size_t)b * sp + (size_t)r];
      }
      const double v = (a == b ? 1.0 : 0.0) - s;
      dm[(size_t)a * sp + (size_t)b] = v;
      dm[(size_t)b * sp + (size_t)a] = v;
    }
  }

  for (int32_t i = 0; i < p; ++i) m->loc[i] = -1;
  double num = 0.0, den = 0.0;
  double *db = m->lfac; /* L is no longer needed: reuse as D * B_j (P x s) */

  for (int32_t j = 0; j < c->j; ++j) {
    if (jg_judge_ncomp(c, j) == 0 && jg_judge_npod(c, j) == 0) continue; /* H_j = 0, g_j = 0 */
    const int32_t s = jg_judge_support(c, j, m->loc, m->support);
    const size_t ss = (size_t)s;
    const int32_t *sup = m->support;
    for (int32_t i = 0; i < s; ++i) m->gs[i] = 0.0;
    for (size_t i = 0; i < ss * ss; ++i) m->hs[i] = 0.0;
    jg_judge_score_info(c, j, fit->theta, fit->beta0, fit->gamma[j], fit->tau[j], m->loc, m->gs,
                        m->hs, s);
    jg_judge_support_reset(m->loc, sup, s);

    /* G = B^T B, with B[r][i] = Linv[r][S_i] nonzero only for r >= S_i. */
    for (int32_t i = 0; i < s; ++i) {
      for (int32_t k = 0; k <= i; ++k) {
        const int32_t r0 = sup[i] > sup[k] ? sup[i] : sup[k];
        double acc = 0.0;
        for (int32_t r = r0; r < p; ++r)
          acc += linv[(size_t)r * sp + (size_t)sup[i]] * linv[(size_t)r * sp + (size_t)sup[k]];
        m->gmat[(size_t)i * ss + (size_t)k] = acc;
        m->gmat[(size_t)k * ss + (size_t)i] = acc;
      }
    }
    /* DB = D B  (P x s). */
    for (int32_t r = 0; r < p; ++r) {
      const double *drow = dm + (size_t)r * sp;
      for (int32_t i = 0; i < s; ++i) {
        double acc = 0.0;
        for (int32_t t = sup[i]; t < p; ++t) acc += drow[t] * linv[(size_t)t * sp + (size_t)sup[i]];
        db[(size_t)r * ss + (size_t)i] = acc;
      }
    }
    /* W = B^T D B (symmetric). */
    for (int32_t i = 0; i < s; ++i) {
      for (int32_t k = 0; k <= i; ++k) {
        double acc = 0.0;
        for (int32_t r = sup[i]; r < p; ++r)
          acc += linv[(size_t)r * sp + (size_t)sup[i]] * db[(size_t)r * ss + (size_t)k];
        m->wmat[(size_t)i * ss + (size_t)k] = acc;
        m->wmat[(size_t)k * ss + (size_t)i] = acc;
      }
    }
    /* X = Hs G, Y = Hs W. */
    for (int32_t i = 0; i < s; ++i) {
      for (int32_t k = 0; k < s; ++k) {
        double ax = 0.0, ay = 0.0;
        for (int32_t t = 0; t < s; ++t) {
          const double h = m->hs[(size_t)i * ss + (size_t)t];
          ax += h * m->gmat[(size_t)t * ss + (size_t)k];
          ay += h * m->wmat[(size_t)t * ss + (size_t)k];
        }
        m->xmat[(size_t)i * ss + (size_t)k] = ax;
        m->ymat[(size_t)i * ss + (size_t)k] = ay;
      }
    }
    double quad = 0.0, tr_m = 0.0, fro2 = 0.0, tr_m2d = 0.0;
    for (int32_t i = 0; i < s; ++i) {
      double gi = 0.0;
      for (int32_t k = 0; k < s; ++k) gi += m->gmat[(size_t)i * ss + (size_t)k] * m->gs[k];
      quad += m->gs[i] * gi;
      tr_m += m->xmat[(size_t)i * ss + (size_t)i];
      for (int32_t k = 0; k < s; ++k) {
        const double xik = m->xmat[(size_t)i * ss + (size_t)k];
        fro2 += xik * m->xmat[(size_t)k * ss + (size_t)i];
        tr_m2d += xik * m->ymat[(size_t)k * ss + (size_t)i];
      }
    }
    num += quad;
    den += tr_m - 2.0 * fro2 + tr_m2d;
  }
  if (!jg_isfinite(num) || !jg_isfinite(den)) return JUDGING_ERR_NUMERICAL;
  *num_out = num;
  *den_out = den;
  return JUDGING_OK;
}

/* ---------------------------------------------------------------------------
 * Driver
 * ------------------------------------------------------------------------- */
int32_t judging_track_uncertainty(const judging_track_data *data,
                                  const judging_track_config *track_config,
                                  const judging_uncertainty_config *config,
                                  const judging_track_fit_result *fit, bool compute_phi,
                                  uint64_t seed, judging_uncertainty_result *out, void *scratch,
                                  size_t scratch_bytes) {
  int32_t st = jg_track_check_shape(data);
  if (st != JUDGING_OK) return st;
  st = jg_track_check_config(track_config);
  if (st != JUDGING_OK) return st;
  st = unc_check_config(config);
  if (st != JUDGING_OK) return st;
  const int32_t n = data->n_projects, nj = data->n_judges;
  st = unc_check_fit(fit, n, nj);
  if (st != JUDGING_OK) return st;
  if (out == nullptr || (n > 0 && (out->sigma == nullptr || out->q == nullptr || out->order == nullptr)))
    return JUDGING_ERR_INVALID_ARG;

  const size_t required = judging_track_uncertainty_scratch_bytes(n, nj, data->n_comparisons);
  if (required == SIZE_MAX) return JUDGING_ERR_SIZE_OVERFLOW;
  st = jg_check_scratch(scratch, scratch_bytes, required);
  if (st != JUDGING_OK) return st;

  jg_arena a;
  unc_mem m;
  jg_arena_init(&a, scratch);
  unc_layout(&a, n, nj, data->n_comparisons, &m);
  jg_track_ctx c;
  st = jg_track_ctx_build(data, track_config, &m.ctx, &c);
  if (st != JUDGING_OK) return st;

  const int32_t p = c.p;
  const size_t sp = (size_t)p, pp = sp * sp;
  const double lam = track_config->lambda, lamb = track_config->lambda_beta;

  /* Step 1: H_data = sum_j H_j at the estimate; H = H_data + Lambda = L L^T. */
  for (size_t i = 0; i < pp; ++i) m.hdata[i] = 0.0;
  for (int32_t i = 0; i < p; ++i) m.grad[i] = 0.0;
  for (int32_t j = 0; j < nj; ++j)
    jg_judge_score_info(&c, j, fit->theta, fit->beta0, fit->gamma[j], fit->tau[j], nullptr, m.grad,
                        m.hdata, p);
  for (size_t i = 0; i < pp; ++i) {
    if (!jg_isfinite(m.hdata[i])) return JUDGING_ERR_NUMERICAL;
  }

  /* Step 2: clustered variance inflation phi. */
  double phi = 1.0, num = 0.0, den = 0.0;
  if (compute_phi) {
    form_precision(m.hdata, 1.0, lam, lamb, p, m.lfac);
    if (!jg_cholesky(m.lfac, p)) return JUDGING_ERR_CHOLESKY_FAILED;
    st = compute_phi_terms(&c, fit, &m, &num, &den);
    if (st != JUDGING_OK) return st;
    if (den > config->eps_den && num > 0.0) phi = jg_clamp(num / den, 1.0, config->phi_max);
  }

  /* Step 3: H_temp = H_data / phi + Lambda = L_temp L_temp^T, Sigma. */
  form_precision(m.hdata, 1.0 / phi, lam, lamb, p, m.lfac);
  if (!jg_cholesky(m.lfac, p)) return JUDGING_ERR_CHOLESKY_FAILED;
  jg_lower_inverse(m.lfac, p, m.linv);
  /* Sigma_psi = L^{-T} L^{-1}: (a, b) = sum_{r >= max(a, b)} Linv[r][a] Linv[r][b]. */
  for (int32_t ia = 0; ia < n; ++ia) {
    for (int32_t ib = 0; ib <= ia; ++ib) {
      double acc = 0.0;
      for (int32_t r = ia; r < p; ++r)
        acc += m.linv[(size_t)r * sp + (size_t)ia] * m.linv[(size_t)r * sp + (size_t)ib];
      if (!jg_isfinite(acc)) return JUDGING_ERR_NUMERICAL;
      out->sigma[(size_t)ia * (size_t)n + (size_t)ib] = acc;
      out->sigma[(size_t)ib * (size_t)n + (size_t)ia] = acc;
    }
  }

  /* Step 4: Monte Carlo marginal Top-K probabilities. */
  const int32_t k_eff = jg_imin(config->k_top, n);
  for (int32_t i = 0; i < n; ++i) out->q[i] = 0.0;
  if (n > 0 && k_eff == n) {
    for (int32_t i = 0; i < n; ++i) out->q[i] = 1.0;
  } else if (n > 0) {
    jg_rng rng;
    jg_rng_seed(&rng, seed);
    for (int32_t s = 0; s < config->mc_draws; ++s) {
      for (int32_t i = 0; i < p; ++i) m.z[i] = jg_rng_normal(&rng);
      jg_backward_subst(m.lfac, p, m.z); /* L_temp^T delta = z */
      int32_t cnt = 0;
      for (int32_t i = 0; i < n; ++i) {
        const double val = fit->theta[i] + m.z[i];
        if (cnt == k_eff && !(val > m.best_val[k_eff - 1])) continue;
        int32_t pos = (cnt < k_eff) ? cnt++ : k_eff - 1;
        while (pos > 0 && m.best_val[pos - 1] < val) {
          m.best_val[pos] = m.best_val[pos - 1];
          m.best_idx[pos] = m.best_idx[pos - 1];
          --pos;
        }
        m.best_val[pos] = val;
        m.best_idx[pos] = i;
      }
      for (int32_t i = 0; i < k_eff; ++i) out->q[m.best_idx[i]] += 1.0;
    }
    const double inv = 1.0 / (double)config->mc_draws;
    for (int32_t i = 0; i < n; ++i) out->q[i] *= inv;
  }

  /* Step 5: shortlist by descending q (ties: theta desc, index asc). */
  for (int32_t i = 0; i < n; ++i) out->order[i] = i;
  const order_ctx oc = {.q = out->q, .theta = fit->theta};
  jg_sort_indices(out->order, m.sort_tmp, n, order_cmp, &oc);
  const int32_t smin = jg_imin(config->shortlist_min, n);
  const int32_t smax = jg_imin(config->shortlist_max, n);
  int32_t size = smin;
  double sum = 0.0;
  for (int32_t i = 0; i < size; ++i) sum += out->q[out->order[i]];
  double cap = k_eff > 0 ? sum / (double)k_eff : 1.0;
  while (size < smax && cap < config->capture_threshold) {
    sum += out->q[out->order[size++]];
    cap = sum / (double)k_eff;
  }

  out->shortlist_size = size;
  out->phi = phi;
  out->capture = cap;
  out->phi_num = num;
  out->phi_den = den;
  return JUDGING_OK;
}
