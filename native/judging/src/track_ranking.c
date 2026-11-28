/*
 * track_ranking.c — Algorithm 1: alternating exact Newton for the joint MAP
 * estimate of (theta, beta0, gamma, tau) (Section 3 of the specification).
 */
#include "internal.h"

/* ---------------------------------------------------------------------------
 * Configuration defaults (docs/judging.md, "Tuned Hyperparameters")
 * ------------------------------------------------------------------------- */
void judging_track_config_default(judging_track_config *out) {
  if (out == nullptr) return;
  *out = (judging_track_config){
      .lambda = 0.30,
      .lambda_beta = 1.0,
      .podium_weight = 0.75,
      .sigma_gamma = 0.75,
      .a_tau = 10.0,
      .b_tau = 7.5,
      .eps_outer = 1e-7,
      .eps_grad = 1e-9,
      .eps_step = 1e-9,
      .eps_box = 1e-12,
      .armijo_c1 = 1e-4,
      .tau_floor = 1e-9,
      .c_min_obs = 6,
      .max_outer_iters = 15,
      .max_inner_iters = 25,
      .max_backtracks = 60,
  };
}

/* ---------------------------------------------------------------------------
 * Scratch layout
 * ------------------------------------------------------------------------- */
typedef struct fit_mem {
  jg_track_ctx_mem ctx;
  double *psi;        /* [P]  current [theta; beta0] */
  double *trial;      /* [P]  line-search candidate */
  double *grad;       /* [P] */
  double *step;       /* [P]  Newton direction */
  double *theta_prev; /* [N] */
  double *hess;       /* [P * P] negative Hessian, then its Cholesky factor */
} fit_mem;

static void fit_layout(jg_arena *a, int32_t n, int32_t j, int32_t k, fit_mem *m) {
  const size_t p = (size_t)n + 1u;
  size_t pp = 0;
  jg_track_ctx_layout(a, n, j, k, &m->ctx);
  m->psi = jg_arena_alloc(a, p, sizeof(double));
  m->trial = jg_arena_alloc(a, p, sizeof(double));
  m->grad = jg_arena_alloc(a, p, sizeof(double));
  m->step = jg_arena_alloc(a, p, sizeof(double));
  m->theta_prev = jg_arena_alloc(a, (size_t)n, sizeof(double));
  if (!jg_mul_size((int64_t)p, (int64_t)p, &pp)) a->overflow = true;
  m->hess = jg_arena_alloc(a, pp, sizeof(double));
}

size_t judging_track_fit_scratch_bytes(int32_t n_projects, int32_t n_judges,
                                       int32_t n_comparisons) {
  if (n_projects < 0 || n_judges < 0 || n_comparisons < 0 || n_projects == INT32_MAX)
    return SIZE_MAX;
  jg_arena a;
  fit_mem m;
  jg_arena_init(&a, nullptr);
  fit_layout(&a, n_projects, n_judges, n_comparisons, &m);
  return a.overflow ? SIZE_MAX : a.used;
}

/* ---------------------------------------------------------------------------
 * Step A — damped Newton on psi = [theta; beta0] with Armijo backtracking
 * ------------------------------------------------------------------------- */
static int32_t step_a(const jg_track_ctx *c, const double *gamma, const double *tau,
                      const fit_mem *m, double *obj) {
  const judging_track_config *cfg = c->cfg;
  const int32_t n = c->n, p = c->p;
  const size_t pp = (size_t)p * (size_t)p;
  double *psi = m->psi, *g = m->grad, *h = m->hess, *dlt = m->step, *trial = m->trial;

  for (int32_t it = 0; it < cfg->max_inner_iters; ++it) {
    /* 1. Gradient and negative Hessian (data + prior Lambda). */
    for (int32_t i = 0; i < p; ++i) g[i] = 0.0;
    for (size_t i = 0; i < pp; ++i) h[i] = 0.0;
    for (int32_t j = 0; j < c->j; ++j)
      jg_judge_score_info(c, j, psi, psi[n], gamma[j], tau[j], nullptr, g, h, p);
    for (int32_t i = 0; i < n; ++i) {
      g[i] -= cfg->lambda * psi[i];
      h[(size_t)i * (size_t)p + (size_t)i] += cfg->lambda;
    }
    g[n] -= cfg->lambda_beta * psi[n];
    h[(size_t)n * (size_t)p + (size_t)n] += cfg->lambda_beta;

    /* 2. Gradient stopping rule. */
    double gmax = 0.0;
    for (int32_t i = 0; i < p; ++i) gmax = jg_max(gmax, fabs(g[i]));
    if (!jg_isfinite(gmax)) return JUDGING_ERR_NUMERICAL;
    if (gmax < cfg->eps_grad) break;

    /* 3. H = L L^T, solve L L^T dpsi = g. */
    if (!jg_cholesky(h, p)) return JUDGING_ERR_CHOLESKY_FAILED;
    for (int32_t i = 0; i < p; ++i) dlt[i] = g[i];
    jg_forward_subst(h, p, dlt);
    jg_backward_subst(h, p, dlt);

    /* 4. Directional derivative. */
    double rho = 0.0, dmax = 0.0;
    for (int32_t i = 0; i < p; ++i) {
      rho += g[i] * dlt[i];
      dmax = jg_max(dmax, fabs(dlt[i]));
    }
    if (!jg_isfinite(rho)) return JUDGING_ERR_NUMERICAL;
    if (!(rho > 0.0)) break;

    /* 5. Armijo backtracking from alpha = 1. */
    double alpha = 1.0, f_new = *obj;
    bool accepted = false;
    for (int32_t bt = 0; bt < cfg->max_backtracks; ++bt) {
      for (int32_t i = 0; i < p; ++i) trial[i] = psi[i] + alpha * dlt[i];
      f_new = jg_track_objective(c, trial, trial[n], gamma, tau);
      if (jg_isfinite(f_new) && f_new >= *obj + cfg->armijo_c1 * alpha * rho) {
        accepted = true;
        break;
      }
      alpha *= 0.5;
    }
    if (!accepted) break; /* no representable ascent left: at the optimum */
    for (int32_t i = 0; i < p; ++i) psi[i] = trial[i];
    *obj = f_new;

    /* 6. Step-size stopping rule. */
    if (alpha * dmax < cfg->eps_step) break;
  }
  return JUDGING_OK;
}

/* ---------------------------------------------------------------------------
 * Step B — projected 2D Newton on (gamma_j, tau_j) for each judge
 * ------------------------------------------------------------------------- */
static int32_t step_b_judge(const jg_track_ctx *c, int32_t j, const double *psi,
                            bool is_phase1_snapshot, double *gamma_j, double *tau_j) {
  const judging_track_config *cfg = c->cfg;
  const double beta0 = psi[c->n];
  const int32_t ncomp = jg_judge_ncomp(c, j);

  if (ncomp == 0 && jg_judge_npod(c, j) == 0) {
    /* No data: the 2D objective is the prior alone, maximised at (1, tau_0). */
    *gamma_j = 1.0;
    *tau_j = (cfg->a_tau - 1.0) / cfg->b_tau;
    return JUDGING_OK;
  }
  /* Phase 1 mid-expo guard: hold gamma_j = 1 for judges with few comparisons. */
  const bool gamma_fixed = is_phase1_snapshot && ncomp < cfg->c_min_obs;
  double gam = gamma_fixed ? 1.0 : jg_clamp(*gamma_j, 0.0, 1.0);
  double tau = *tau_j;

  jg_judge2d cur;
  jg_judge_2d(c, j, psi, beta0, gam, tau, true, &cur);
  if (!jg_isfinite(cur.f)) return JUDGING_ERR_NUMERICAL;

  for (int32_t it = 0; it < cfg->max_inner_iters; ++it) {
    /* KKT active-set check on the box gamma in [0, 1]. */
    const bool active = gamma_fixed || (gam <= cfg->eps_box && cur.g_g <= 0.0) ||
                        (gam >= 1.0 - cfg->eps_box && cur.g_g >= 0.0);
    const double pg = jg_max(active ? 0.0 : fabs(cur.g_g), fabs(cur.g_t));
    if (!jg_isfinite(pg)) return JUDGING_ERR_NUMERICAL;
    if (pg < cfg->eps_grad) break;

    double dg = 0.0, dt = 0.0;
    if (active) {
      dt = cur.g_t / cur.h_tt; /* h_tt >= (a_tau - 1) / tau^2 > 0 */
    } else {
      const double det = cur.h_gg * cur.h_tt - cur.h_gt * cur.h_gt;
      if (det > 0.0 && jg_isfinite(det)) {
        dg = (cur.h_tt * cur.g_g - cur.h_gt * cur.g_t) / det;
        dt = (cur.h_gg * cur.g_t - cur.h_gt * cur.g_g) / det;
      } else { /* safeguard: diagonal Newton (h_gg >= 1/sigma^2 > 0) */
        dg = cur.g_g / cur.h_gg;
        dt = cur.g_t / cur.h_tt;
      }
    }

    /* Interior-point cap on alpha so tau stays positive, then projected
     * backtracking until the 2D objective does not decrease. */
    double alpha = 1.0;
    if (dt < 0.0) alpha = jg_min(alpha, 0.5 * tau / fabs(dt));
    bool accepted = false;
    double g_new = gam, t_new = tau, f_new = cur.f;
    for (int32_t bt = 0; bt < cfg->max_backtracks; ++bt) {
      t_new = tau + alpha * dt;
      g_new = gamma_fixed ? 1.0 : jg_clamp(gam + alpha * dg, 0.0, 1.0);
      if (t_new > cfg->tau_floor) {
        jg_judge2d trial;
        jg_judge_2d(c, j, psi, beta0, g_new, t_new, false, &trial);
        f_new = trial.f;
        if (jg_isfinite(f_new) && f_new >= cur.f) {
          accepted = true;
          break;
        }
      }
      alpha *= 0.5;
    }
    if (!accepted) break;
    const double moved = jg_max(fabs(g_new - gam), fabs(t_new - tau));
    gam = g_new;
    tau = t_new;
    jg_judge_2d(c, j, psi, beta0, gam, tau, true, &cur);
    if (!jg_isfinite(cur.f)) return JUDGING_ERR_NUMERICAL;
    if (moved < cfg->eps_step) break;
  }
  *gamma_j = gam;
  *tau_j = tau;
  return JUDGING_OK;
}

/* ---------------------------------------------------------------------------
 * Driver
 * ------------------------------------------------------------------------- */
int32_t judging_track_fit(const judging_track_data *data, const judging_track_config *config,
                          bool is_phase1_snapshot, judging_track_fit_result *out, void *scratch,
                          size_t scratch_bytes) {
  int32_t st = jg_track_check_shape(data);
  if (st != JUDGING_OK) return st;
  st = jg_track_check_config(config);
  if (st != JUDGING_OK) return st;
  const int32_t n = data->n_projects, nj = data->n_judges;
  if (out == nullptr || (n > 0 && out->theta == nullptr) ||
      (nj > 0 && (out->gamma == nullptr || out->tau == nullptr)))
    return JUDGING_ERR_INVALID_ARG;

  const size_t required = judging_track_fit_scratch_bytes(n, nj, data->n_comparisons);
  if (required == SIZE_MAX) return JUDGING_ERR_SIZE_OVERFLOW;
  st = jg_check_scratch(scratch, scratch_bytes, required);
  if (st != JUDGING_OK) return st;

  jg_arena a;
  fit_mem m;
  jg_arena_init(&a, scratch);
  fit_layout(&a, n, nj, data->n_comparisons, &m);

  jg_track_ctx c;
  st = jg_track_ctx_build(data, config, &m.ctx, &c);
  if (st != JUDGING_OK) return st;

  /* Initialisation: theta = 0, beta0 = 0, gamma = 1, tau = tau_0. */
  const double tau0 = (config->a_tau - 1.0) / config->b_tau;
  double *gamma = out->gamma, *tau = out->tau, *psi = m.psi;
  for (int32_t i = 0; i < c.p; ++i) psi[i] = 0.0;
  for (int32_t j = 0; j < nj; ++j) {
    gamma[j] = 1.0;
    tau[j] = tau0;
  }
  double obj = jg_track_objective(&c, psi, psi[n], gamma, tau);
  if (!jg_isfinite(obj)) return JUDGING_ERR_NUMERICAL;

  int32_t iters = 0;
  bool converged = false;
  for (int32_t t = 0; t < config->max_outer_iters; ++t) {
    ++iters;
    for (int32_t i = 0; i < n; ++i) m.theta_prev[i] = psi[i];

    st = step_a(&c, gamma, tau, &m, &obj);
    if (st != JUDGING_OK) return st;

    for (int32_t j = 0; j < nj; ++j) {
      st = step_b_judge(&c, j, psi, is_phase1_snapshot, &gamma[j], &tau[j]);
      if (st != JUDGING_OK) return st;
    }
    obj = jg_track_objective(&c, psi, psi[n], gamma, tau);
    if (!jg_isfinite(obj)) return JUDGING_ERR_NUMERICAL;

    double dmax = 0.0;
    for (int32_t i = 0; i < n; ++i) dmax = jg_max(dmax, fabs(psi[i] - m.theta_prev[i]));
    if (dmax < config->eps_outer) {
      converged = true;
      break;
    }
  }

  for (int32_t i = 0; i < n; ++i) out->theta[i] = psi[i];
  out->beta0 = psi[n];
  out->log_posterior = obj;
  out->outer_iterations = iters;
  out->converged = converged ? 1 : 0;
  out->reserved = 0;
  return JUDGING_OK;
}
