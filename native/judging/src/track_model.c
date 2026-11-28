/*
 * track_model.c — the track ranking likelihood (Sections 2.2-2.4) shared by
 * Algorithm 1 (fitting) and Algorithm 2 (uncertainty): validation, ordered
 * logistic terms with exact derivatives, Plackett-Luce podium terms, and the
 * per-judge score / information assembly.
 */
#include "internal.h"

/* ===========================================================================
 * Numerically safe primitives (Section 2.2)
 * ========================================================================= */

/** Overflow-safe softplus sp(u) = max(u, 0) + log(1 + e^{-|u|}). */
static inline double jg_softplus(double u) { return jg_max(u, 0.0) + log1p(exp(-fabs(u))); }

/** Logistic sigmoid without overflow. */
static inline double jg_sigmoid(double u) {
  if (u >= 0.0) return 1.0 / (1.0 + exp(-u));
  const double e = exp(u);
  return e / (1.0 + e);
}

/** h(tau) = log(1 - e^{-tau}) = log(-expm1(-tau)). */
static inline double jg_h(double tau) { return log(-expm1(-tau)); }
/** h'(tau) = 1 / expm1(tau). */
static inline double jg_hp(double tau) { return 1.0 / expm1(tau); }

/** Ordered logistic log-likelihood and its partial derivatives in (x, tau). */
typedef struct jg_ol {
  double l, dx, dxx, dt, dtt, dxt;
} jg_ol;

/*
 * Log-likelihood value only. The r = +1 / -1 rows of the specification table
 * are evaluated through the identity sp(u) - u = sp(-u):
 *   r = +1: x + h - sp(x) - sp(x - tau)          = h - sp(-x) - sp(x - tau)
 *   r = -1: x + tau + h - sp(x + tau) - sp(x)    = h - sp(-x - tau) - sp(x)
 * which are algebraically identical and avoid the x - sp(x) cancellation for
 * large |x|.
 */
static inline double jg_ol_value(double x, double tau, int32_t r) {
  switch (r) {
    case 2: return -jg_softplus(tau - x);
    case 1: return jg_h(tau) - jg_softplus(-x) - jg_softplus(x - tau);
    case -1: return jg_h(tau) - jg_softplus(-x - tau) - jg_softplus(x);
    default: return -jg_softplus(x + tau); /* r == -2 */
  }
}

/* Exact derivatives (specification table, Section 2.2). Complements such as
 * 1 - s are evaluated as sigma(-u) directly to keep full relative precision. */
static inline void jg_ol_full(double x, double tau, int32_t r, jg_ol *o) {
  o->l = jg_ol_value(x, tau, r);
  switch (r) {
    case 2: {
      const double sm = jg_sigmoid(x - tau), smc = jg_sigmoid(tau - x);
      const double w = sm * smc;
      o->dx = smc;
      o->dxx = -w;
      o->dt = -smc;
      o->dtt = -w;
      o->dxt = w;
      break;
    }
    case 1: {
      const double s0 = jg_sigmoid(x), s0c = jg_sigmoid(-x);
      const double sm = jg_sigmoid(x - tau), smc = jg_sigmoid(tau - x);
      const double hp = jg_hp(tau), hpp = -hp * (1.0 + hp);
      const double wm = sm * smc;
      o->dx = s0c - sm; /* 1 - s0 - s_- */
      o->dxx = -(s0 * s0c) - wm;
      o->dt = hp + sm;
      o->dtt = hpp - wm;
      o->dxt = wm;
      break;
    }
    case -1: {
      const double s0 = jg_sigmoid(x), s0c = jg_sigmoid(-x);
      const double sp = jg_sigmoid(x + tau), spc = jg_sigmoid(-x - tau);
      const double hp = jg_hp(tau), hpp = -hp * (1.0 + hp);
      const double wp = sp * spc;
      o->dx = spc - s0; /* 1 - s_+ - s0 */
      o->dxx = -wp - (s0 * s0c);
      o->dt = spc + hp; /* 1 + h' - s_+ */
      o->dtt = hpp - wp;
      o->dxt = -wp;
      break;
    }
    default: { /* r == -2 */
      const double sp = jg_sigmoid(x + tau), spc = jg_sigmoid(-x - tau);
      const double w = sp * spc;
      o->dx = -sp;
      o->dxx = -w;
      o->dt = -sp;
      o->dtt = -w;
      o->dxt = -w;
      break;
    }
  }
}

/* ===========================================================================
 * Plackett-Luce podium step (Section 2.3)
 * ========================================================================= */

/**
 * Softmax of gamma * theta over the risk set R = V \ removed. Writes soft[i]
 * for each position i of V (0 for removed entries) and returns log sum exp
 * (including the stabilising max M). Optionally returns the softmax mean and
 * variance of theta. R is non-empty by validation (m_j <= |V_j|).
 */
static double jg_pl_step(const int32_t *v, int32_t nv, const uint8_t *removed,
                         const double *theta, double gamma, double *soft, double *tbar,
                         double *var) {
  double m = -DBL_MAX;
  for (int32_t i = 0; i < nv; ++i) {
    if (!removed[v[i]]) m = jg_max(m, gamma * theta[v[i]]);
  }
  double z = 0.0;
  for (int32_t i = 0; i < nv; ++i) {
    if (removed[v[i]]) {
      soft[i] = 0.0;
    } else {
      const double e = exp(gamma * theta[v[i]] - m);
      soft[i] = e;
      z += e;
    }
  }
  const double inv = 1.0 / z;
  double mean = 0.0;
  for (int32_t i = 0; i < nv; ++i) {
    soft[i] *= inv;
    mean += soft[i] * theta[v[i]];
  }
  if (tbar) *tbar = mean;
  if (var) {
    double s2 = 0.0;
    for (int32_t i = 0; i < nv; ++i) {
      const double dlt = theta[v[i]] - mean;
      s2 += soft[i] * dlt * dlt;
    }
    *var = s2;
  }
  return m + log(z);
}

/** ell_pod,j and (optionally) its first/second derivative in gamma_j. */
static double jg_podium_gamma(const jg_track_ctx *c, int32_t j, const double *theta,
                              double gamma, double *d1, double *d2) {
  const judging_track_data *d = c->data;
  const int32_t *pod = d->podium_items + d->podium_offsets[j];
  const int32_t mj = jg_judge_npod(c, j);
  const int32_t *v = d->visited_items + d->visited_offsets[j];
  const int32_t nv = d->visited_offsets[j + 1] - d->visited_offsets[j];
  const double w = c->cfg->podium_weight;
  double val = 0.0, g1 = 0.0, g2 = 0.0;
  for (int32_t m = 0; m < mj; ++m) {
    double tbar = 0.0, var = 0.0;
    const double lse = jg_pl_step(v, nv, c->removed, theta, gamma, c->soft, d1 ? &tbar : nullptr,
                                  d2 ? &var : nullptr);
    val += gamma * theta[pod[m]] - lse;
    g1 += theta[pod[m]] - tbar;
    g2 += var;
    c->removed[pod[m]] = 1;
  }
  for (int32_t m = 0; m < mj; ++m) c->removed[pod[m]] = 0;
  if (d1) *d1 = w * g1;
  if (d2) *d2 = -w * g2;
  return w * val;
}

/* ===========================================================================
 * Validation and context
 * ========================================================================= */

void jg_track_ctx_layout(jg_arena *a, int32_t n, int32_t j, int32_t k, jg_track_ctx_mem *mem) {
  mem->vmark = jg_arena_alloc(a, (size_t)n, sizeof(int32_t));
  mem->comp_offsets = jg_arena_alloc(a, (size_t)j + 1u, sizeof(int32_t));
  mem->comp_index = jg_arena_alloc(a, (size_t)k, sizeof(int32_t));
  mem->removed = jg_arena_alloc(a, (size_t)n, sizeof(uint8_t));
  mem->soft = jg_arena_alloc(a, (size_t)n, sizeof(double));
}

int32_t jg_track_check_shape(const judging_track_data *d) {
  if (d == nullptr) return JUDGING_ERR_INVALID_ARG;
  if (d->n_projects < 0 || d->n_judges < 0 || d->n_comparisons < 0) return JUDGING_ERR_INVALID_ARG;
  if (d->n_projects == INT32_MAX) return JUDGING_ERR_SIZE_OVERFLOW; /* P = N + 1 */
  if (d->n_comparisons > 0 &&
      (!d->comp_judge || !d->comp_a || !d->comp_b || !d->comp_rating))
    return JUDGING_ERR_INVALID_ARG;
  if (d->n_judges > 0 && (!d->visited_offsets || !d->podium_offsets)) return JUDGING_ERR_INVALID_ARG;
  return JUDGING_OK;
}

int32_t jg_track_check_config(const judging_track_config *c) {
  if (c == nullptr) return JUDGING_ERR_INVALID_ARG;
  const double vals[] = {c->lambda, c->lambda_beta, c->podium_weight, c->sigma_gamma,
                         c->a_tau, c->b_tau, c->eps_outer, c->eps_grad, c->eps_step,
                         c->eps_box, c->armijo_c1, c->tau_floor};
  for (size_t i = 0; i < sizeof vals / sizeof vals[0]; ++i) {
    if (!jg_isfinite(vals[i])) return JUDGING_ERR_INVALID_CONFIG;
  }
  if (!(c->lambda > 0.0) || !(c->lambda_beta > 0.0) || !(c->podium_weight >= 0.0) ||
      !(c->sigma_gamma > 0.0) || !(c->a_tau > 1.0) || !(c->b_tau > 0.0) ||
      !(c->eps_outer >= 0.0) || !(c->eps_grad >= 0.0) || !(c->eps_step >= 0.0) ||
      !(c->eps_box >= 0.0) || !(c->eps_box < 0.5) || !(c->armijo_c1 > 0.0) ||
      !(c->armijo_c1 < 1.0) || !(c->tau_floor > 0.0))
    return JUDGING_ERR_INVALID_CONFIG;
  if (c->c_min_obs < 0 || c->max_outer_iters < 0 || c->max_inner_iters < 0 ||
      c->max_backtracks < 1)
    return JUDGING_ERR_INVALID_CONFIG;
  /* The prior mode tau_0 must lie strictly above the floor. */
  if (!((c->a_tau - 1.0) / c->b_tau > c->tau_floor)) return JUDGING_ERR_INVALID_CONFIG;
  return JUDGING_OK;
}

static int32_t jg_check_csr(const int32_t *offsets, const int32_t *items, int32_t j) {
  if (j == 0) return JUDGING_OK;
  if (offsets[0] != 0) return JUDGING_ERR_INVALID_ARG;
  for (int32_t i = 0; i < j; ++i) {
    if (offsets[i + 1] < offsets[i]) return JUDGING_ERR_INVALID_ARG;
  }
  if (offsets[j] > 0 && items == nullptr) return JUDGING_ERR_INVALID_ARG;
  return JUDGING_OK;
}

int32_t jg_track_ctx_build(const judging_track_data *d, const judging_track_config *cfg,
                           const jg_track_ctx_mem *mem, jg_track_ctx *ctx) {
  const int32_t n = d->n_projects, nj = d->n_judges, nk = d->n_comparisons;
  int32_t st = jg_check_csr(d->visited_offsets, d->visited_items, nj);
  if (st != JUDGING_OK) return st;
  st = jg_check_csr(d->podium_offsets, d->podium_items, nj);
  if (st != JUDGING_OK) return st;

  /* Comparisons: ranges, ratings, a != b; bucket them by judge (CSR). */
  for (int32_t j = 0; j <= nj; ++j) mem->comp_offsets[j] = 0;
  for (int32_t k = 0; k < nk; ++k) {
    const int32_t j = d->comp_judge[k], a = d->comp_a[k], b = d->comp_b[k], r = d->comp_rating[k];
    if (j < 0 || j >= nj || a < 0 || a >= n || b < 0 || b >= n || a == b)
      return JUDGING_ERR_INVALID_ARG;
    if (r != -2 && r != -1 && r != 1 && r != 2) return JUDGING_ERR_INVALID_ARG;
    mem->comp_offsets[j + 1] += 1;
  }
  for (int32_t j = 0; j < nj; ++j) mem->comp_offsets[j + 1] += mem->comp_offsets[j];
  /* Fill using comp_offsets[j] as a cursor, then shift the array back. */
  for (int32_t k = 0; k < nk; ++k) {
    const int32_t j = d->comp_judge[k];
    mem->comp_index[mem->comp_offsets[j]++] = k;
  }
  for (int32_t j = nj; j > 0; --j) mem->comp_offsets[j] = mem->comp_offsets[j - 1];
  mem->comp_offsets[0] = 0;

  /* Visited sets distinct and in range; podium distinct, within V_j. */
  for (int32_t p = 0; p < n; ++p) mem->vmark[p] = 0;
  for (int32_t j = 0; j < nj; ++j) {
    const int32_t stamp = j + 1;
    for (int32_t i = d->visited_offsets[j]; i < d->visited_offsets[j + 1]; ++i) {
      const int32_t p = d->visited_items[i];
      if (p < 0 || p >= n || mem->vmark[p] == stamp) return JUDGING_ERR_INVALID_ARG;
      mem->vmark[p] = stamp;
    }
    for (int32_t i = d->podium_offsets[j]; i < d->podium_offsets[j + 1]; ++i) {
      const int32_t p = d->podium_items[i];
      if (p < 0 || p >= n || mem->vmark[p] != stamp) return JUDGING_ERR_INVALID_ARG;
      mem->vmark[p] = -stamp; /* used: a repeat fails the != stamp test */
    }
  }

  for (int32_t p = 0; p < n; ++p) {
    mem->removed[p] = 0;
    mem->soft[p] = 0.0;
  }
  ctx->data = d;
  ctx->cfg = cfg;
  ctx->n = n;
  ctx->j = nj;
  ctx->k = nk;
  ctx->p = n + 1;
  ctx->comp_offsets = mem->comp_offsets;
  ctx->comp_index = mem->comp_index;
  ctx->removed = mem->removed;
  ctx->soft = mem->soft;
  return JUDGING_OK;
}

/* ===========================================================================
 * Objective and derivatives
 * ========================================================================= */

/** L_j(psi, gamma_j, tau_j) without priors. */
static double jg_judge_loglik(const jg_track_ctx *c, int32_t j, const double *theta,
                              double beta0, double gamma, double tau) {
  const judging_track_data *d = c->data;
  double s = 0.0;
  for (int32_t i = c->comp_offsets[j]; i < c->comp_offsets[j + 1]; ++i) {
    const int32_t k = c->comp_index[i];
    const double dk = theta[d->comp_a[k]] - theta[d->comp_b[k]] + beta0;
    s += jg_ol_value(gamma * dk, tau, d->comp_rating[k]);
  }
  if (jg_judge_npod(c, j) > 0) s += jg_podium_gamma(c, j, theta, gamma, nullptr, nullptr);
  return s;
}

static inline double jg_judge_prior(const judging_track_config *cfg, double gamma, double tau) {
  const double om = 1.0 - gamma;
  return -om * om / (2.0 * cfg->sigma_gamma * cfg->sigma_gamma) + (cfg->a_tau - 1.0) * log(tau) -
         cfg->b_tau * tau;
}

double jg_track_objective(const jg_track_ctx *c, const double *theta, double beta0,
                          const double *gamma, const double *tau) {
  const judging_track_config *cfg = c->cfg;
  double s = 0.0;
  for (int32_t j = 0; j < c->j; ++j) {
    s += jg_judge_loglik(c, j, theta, beta0, gamma[j], tau[j]);
    s += jg_judge_prior(cfg, gamma[j], tau[j]);
  }
  double t2 = 0.0;
  for (int32_t p = 0; p < c->n; ++p) t2 += theta[p] * theta[p];
  return s - 0.5 * cfg->lambda * t2 - 0.5 * cfg->lambda_beta * beta0 * beta0;
}

static inline int32_t jg_mapi(const int32_t *map, int32_t i) { return map ? map[i] : i; }

void jg_judge_score_info(const jg_track_ctx *c, int32_t j, const double *theta, double beta0,
                         double gamma, double tau, const int32_t *map, double *g, double *h,
                         int32_t ld) {
  const judging_track_data *d = c->data;
  const size_t sld = (size_t)ld;
  const int32_t ib = jg_mapi(map, c->n);

  /* Ordered logistic comparisons: s = (+1, -1, +1) on (a, b, beta0). */
  for (int32_t i = c->comp_offsets[j]; i < c->comp_offsets[j + 1]; ++i) {
    const int32_t k = c->comp_index[i];
    const int32_t a = d->comp_a[k], b = d->comp_b[k];
    const double dk = theta[a] - theta[b] + beta0;
    jg_ol o;
    jg_ol_full(gamma * dk, tau, d->comp_rating[k], &o);
    const double gk = gamma * o.dx;
    const double hk = -gamma * gamma * o.dxx;
    const int32_t idx[3] = {jg_mapi(map, a), jg_mapi(map, b), ib};
    const double sv[3] = {1.0, -1.0, 1.0};
    for (int u = 0; u < 3; ++u) {
      g[idx[u]] += gk * sv[u];
      for (int w = 0; w < 3; ++w) h[(size_t)idx[u] * sld + (size_t)idx[w]] += hk * sv[u] * sv[w];
    }
  }

  /* Plackett-Luce podium: w*gamma*(e_pi - s) and w*gamma^2*(diag(s) - s s^T). */
  const int32_t mj = jg_judge_npod(c, j);
  if (mj == 0) return;
  const int32_t *pod = d->podium_items + d->podium_offsets[j];
  const int32_t *v = d->visited_items + d->visited_offsets[j];
  const int32_t nv = d->visited_offsets[j + 1] - d->visited_offsets[j];
  const double w = c->cfg->podium_weight;
  const double wg = w * gamma, wg2 = w * gamma * gamma;
  double *soft = c->soft;
  for (int32_t m = 0; m < mj; ++m) {
    (void)jg_pl_step(v, nv, c->removed, theta, gamma, soft, nullptr, nullptr);
    g[jg_mapi(map, pod[m])] += wg;
    for (int32_t x = 0; x < nv; ++x) {
      if (c->removed[v[x]]) continue;
      const int32_t ix = jg_mapi(map, v[x]);
      const double sx = soft[x];
      g[ix] -= wg * sx;
      double *row = h + (size_t)ix * sld;
      row[ix] += wg2 * sx;
      for (int32_t y = 0; y < nv; ++y) {
        if (c->removed[v[y]]) continue;
        row[jg_mapi(map, v[y])] -= wg2 * sx * soft[y];
      }
    }
    c->removed[pod[m]] = 1;
  }
  for (int32_t m = 0; m < mj; ++m) c->removed[pod[m]] = 0;
}

int32_t jg_judge_support(const jg_track_ctx *c, int32_t j, int32_t *loc, int32_t *support) {
  const judging_track_data *d = c->data;
  int32_t s = 0;
  loc[c->n] = s;
  support[s++] = c->n;
  for (int32_t i = c->comp_offsets[j]; i < c->comp_offsets[j + 1]; ++i) {
    const int32_t k = c->comp_index[i];
    const int32_t ends[2] = {d->comp_a[k], d->comp_b[k]};
    for (int e = 0; e < 2; ++e) {
      if (loc[ends[e]] < 0) {
        loc[ends[e]] = s;
        support[s++] = ends[e];
      }
    }
  }
  if (jg_judge_npod(c, j) > 0) {
    for (int32_t i = d->visited_offsets[j]; i < d->visited_offsets[j + 1]; ++i) {
      const int32_t p = d->visited_items[i];
      if (loc[p] < 0) {
        loc[p] = s;
        support[s++] = p;
      }
    }
  }
  return s;
}

void jg_judge_support_reset(int32_t *loc, const int32_t *support, int32_t s) {
  for (int32_t i = 0; i < s; ++i) loc[support[i]] = -1;
}

void jg_judge_2d(const jg_track_ctx *c, int32_t j, const double *theta, double beta0,
                 double gamma, double tau, bool derivs, jg_judge2d *out) {
  const judging_track_data *d = c->data;
  const judging_track_config *cfg = c->cfg;
  const double inv_s2 = 1.0 / (cfg->sigma_gamma * cfg->sigma_gamma);
  if (!derivs) {
    out->f = jg_judge_loglik(c, j, theta, beta0, gamma, tau) + jg_judge_prior(cfg, gamma, tau);
    return;
  }
  double f = 0.0, gg = 0.0, gt = 0.0, hgg = 0.0, hgt = 0.0, htt = 0.0;
  for (int32_t i = c->comp_offsets[j]; i < c->comp_offsets[j + 1]; ++i) {
    const int32_t k = c->comp_index[i];
    const double dk = theta[d->comp_a[k]] - theta[d->comp_b[k]] + beta0;
    jg_ol o;
    jg_ol_full(gamma * dk, tau, d->comp_rating[k], &o);
    /* Chain rule with x_k = gamma_j * d_k. */
    f += o.l;
    gg += dk * o.dx;
    gt += o.dt;
    hgg -= dk * dk * o.dxx;
    hgt -= dk * o.dxt;
    htt -= o.dtt;
  }
  if (jg_judge_npod(c, j) > 0) {
    double p1 = 0.0, p2 = 0.0;
    f += jg_podium_gamma(c, j, theta, gamma, &p1, &p2);
    gg += p1;
    hgg -= p2;
  }
  /* Priors: -(1 - gamma)^2 / (2 sigma^2) + (a - 1) log tau - b tau. */
  f += jg_judge_prior(cfg, gamma, tau);
  gg += (1.0 - gamma) * inv_s2;
  hgg += inv_s2;
  gt += (cfg->a_tau - 1.0) / tau - cfg->b_tau;
  htt += (cfg->a_tau - 1.0) / (tau * tau);
  out->f = f;
  out->g_g = gg;
  out->g_t = gt;
  out->h_gg = hgg;
  out->h_gt = hgt;
  out->h_tt = htt;
}
