/**
 * @file track_ranking.c
 * @brief Track ranking joint MAP solver using alternating exact Newton
 *        (see `docs/judging.md`, "Fitting (Alternating Exact Newton)").
 */
#include "internal.h"

/**
 * @brief Populate a track_config struct with the tuned defaults from `docs/judging.md`.
 *
 * @param[out] out Target configuration struct (no-op if NULL).
 */
void track_config_default(track_config *out) {
  if (out == nullptr) return;
  *out = (track_config){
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

/**
 * @brief Scratch slices required by track_fit().
 */
typedef struct track_fit_scratch {
  track_model_scratch ctx;
  double *psi;
  double *trial;
  double *grad;
  double *step;
  double *theta_prev;
  double *hess;
} track_fit_scratch;

/**
 * @brief Reserve scratch slices for track_fit() from an arena.
 *
 * @param[in,out] arena Scratch arena.
 * @param n_projects    Number of projects N.
 * @param n_judges      Number of judges J.
 * @param n_comparisons Number of comparisons K.
 * @param[out] mem      Populated scratch slice pointers.
 */
static void track_fit_scratch_layout(scratch_arena *arena, int32_t n_projects, int32_t n_judges,
                                     int32_t n_comparisons, track_fit_scratch *mem) {
  const size_t p = (size_t)n_projects + 1u;
  size_t pp = 0;
  track_model_scratch_layout(arena, n_projects, n_judges, n_comparisons, &mem->ctx);
  mem->psi = scratch_arena_alloc(arena, p, sizeof(double));
  mem->trial = scratch_arena_alloc(arena, p, sizeof(double));
  mem->grad = scratch_arena_alloc(arena, p, sizeof(double));
  mem->step = scratch_arena_alloc(arena, p, sizeof(double));
  mem->theta_prev = scratch_arena_alloc(arena, (size_t)n_projects, sizeof(double));
  if (!checked_mul_size((int64_t)p, (int64_t)p, &pp)) arena->overflow = true;
  mem->hess = scratch_arena_alloc(arena, pp, sizeof(double));
}

/**
 * @brief Compute the exact scratch buffer size in bytes required by track_fit().
 *
 * @param n_projects    Number of projects N.
 * @param n_judges      Number of judges J.
 * @param n_comparisons Number of comparisons K.
 * @return Required scratch size in bytes, or `SIZE_MAX` on invalid dimensions or overflow.
 */
size_t track_fit_scratch_bytes(int32_t n_projects, int32_t n_judges, int32_t n_comparisons) {
  if (n_projects < 0 || n_judges < 0 || n_comparisons < 0 || n_projects == INT32_MAX)
    return SIZE_MAX;
  scratch_arena arena;
  track_fit_scratch mem;
  scratch_arena_init(&arena, nullptr);
  track_fit_scratch_layout(&arena, n_projects, n_judges, n_comparisons, &mem);
  return arena.overflow ? SIZE_MAX : arena.used;
}

/**
 * @brief Optimize `psi = [theta; beta0]` for fixed `(gamma, tau)` via damped Newton
 *        with dense Cholesky solves and Armijo backtracking.
 *
 * @param ctx        Track model context.
 * @param gamma      Fixed judge reliability weights of length J.
 * @param tau        Fixed judge comparison thresholds of length J.
 * @param mem        Solver scratch buffers (`mem->psi` updated in place).
 * @param[in,out] obj Current MAP objective value, updated on accepted steps.
 * @return `STATUS_OK`, `STATUS_ERR_CHOLESKY_FAILED`, or `STATUS_ERR_NUMERICAL`.
 */
static int32_t optimize_psi_newton(const track_model_ctx *ctx, const double *gamma,
                                   const double *tau, const track_fit_scratch *mem, double *obj) {
  const track_config *cfg = ctx->cfg;
  const int32_t n = ctx->n_projects, p = ctx->psi_dim;
  const size_t pp = (size_t)p * (size_t)p;
  double *psi = mem->psi, *g = mem->grad, *h = mem->hess, *dlt = mem->step, *trial = mem->trial;

  for (int32_t it = 0; it < cfg->max_inner_iters; ++it) {
    /* 1. Assemble data score g = sum_j g_j and negative Hessian H = sum_j H_j, then add
     *    Gaussian priors (-lambda * theta, -lambda_beta * beta0) so H >= min(lambda, lambda_beta) I > 0. */
    for (int32_t i = 0; i < p; ++i) g[i] = 0.0;
    for (size_t i = 0; i < pp; ++i) h[i] = 0.0;
    for (int32_t j = 0; j < ctx->n_judges; ++j)
      judge_accumulate_score_and_hessian(ctx, j, psi, psi[n], gamma[j], tau[j], nullptr, g, h, p);
    for (int32_t i = 0; i < n; ++i) {
      g[i] -= cfg->lambda * psi[i];
      h[(size_t)i * (size_t)p + (size_t)i] += cfg->lambda;
    }
    g[n] -= cfg->lambda_beta * psi[n];
    h[(size_t)n * (size_t)p + (size_t)n] += cfg->lambda_beta;

    /* 2. Stop when the infinity norm of the gradient is below eps_grad. */
    double gmax = 0.0;
    for (int32_t i = 0; i < p; ++i) gmax = max_f64(gmax, fabs(g[i]));
    if (!is_finite_f64(gmax)) return STATUS_ERR_NUMERICAL;
    if (gmax < cfg->eps_grad) break;

    /* 3. Factor H = L L^T and solve L L^T delta_psi = g for the Newton ascent direction. */
    if (!cholesky_decompose(h, p)) return STATUS_ERR_CHOLESKY_FAILED;
    for (int32_t i = 0; i < p; ++i) dlt[i] = g[i];
    forward_substitute(h, p, dlt);
    backward_substitute(h, p, dlt);

    /* 4. Directional derivative rho = g^T delta_psi (must be > 0 for ascent) and max step size. */
    double rho = 0.0, dmax = 0.0;
    for (int32_t i = 0; i < p; ++i) {
      rho += g[i] * dlt[i];
      dmax = max_f64(dmax, fabs(dlt[i]));
    }
    if (!is_finite_f64(rho)) return STATUS_ERR_NUMERICAL;
    if (!(rho > 0.0)) break;

    /* 5. Armijo backtracking from alpha = 1 until L(psi + alpha*dlt) >= L(psi) + c1*alpha*rho. */
    double alpha = 1.0, f_new = *obj;
    bool accepted = false;
    for (int32_t bt = 0; bt < cfg->max_backtracks; ++bt) {
      for (int32_t i = 0; i < p; ++i) trial[i] = psi[i] + alpha * dlt[i];
      f_new = track_map_objective(ctx, trial, trial[n], gamma, tau);
      if (is_finite_f64(f_new) && f_new >= *obj + cfg->armijo_c1 * alpha * rho) {
        accepted = true;
        break;
      }
      alpha *= 0.5;
    }
    /* If no representable step improves the objective, we are already at the numerical optimum. */
    if (!accepted) break;
    for (int32_t i = 0; i < p; ++i) psi[i] = trial[i];
    *obj = f_new;

    /* 6. Stop when the accepted step is smaller than eps_step. */
    if (alpha * dmax < cfg->eps_step) break;
  }
  return STATUS_OK;
}

/**
 * @brief Optimize a single judge's `(gamma_j, tau_j)` via projected 2D Newton
 *        with KKT active-set clamping on `gamma_j in [0, 1]` and interior-point
 *        damping on `tau_j > 0`.
 *
 * @param ctx                Track model context.
 * @param j                  Judge index.
 * @param psi                Current `[theta; beta0]` vector of length `N + 1`.
 * @param is_phase1_snapshot When true, holds `gamma_j = 1` if judge `j` has fewer
 *                           than `cfg->c_min_obs` comparisons.
 * @param[in,out] gamma_j    Judge reliability weight.
 * @param[in,out] tau_j      Judge comparison threshold.
 * @return `STATUS_OK` or `STATUS_ERR_NUMERICAL`.
 */
static int32_t optimize_judge_params_newton(const track_model_ctx *ctx, int32_t j,
                                            const double *psi, bool is_phase1_snapshot,
                                            double *gamma_j, double *tau_j) {
  const track_config *cfg = ctx->cfg;
  const double beta0 = psi[ctx->n_projects];
  const int32_t ncomp = judge_comparison_count(ctx, j);

  if (ncomp == 0 && judge_podium_count(ctx, j) == 0) {
    /* Without observations, the 2D objective reduces to the prior mode (1, tau_0). */
    *gamma_j = 1.0;
    *tau_j = (cfg->a_tau - 1.0) / cfg->b_tau;
    return STATUS_OK;
  }
  /* Phase 1 guard: hold gamma_j = 1 during mid-expo snapshots when a judge has < c_min_obs comparisons. */
  const bool gamma_fixed = is_phase1_snapshot && ncomp < cfg->c_min_obs;
  double gam = gamma_fixed ? 1.0 : clamp_f64(*gamma_j, 0.0, 1.0);
  double tau = *tau_j;

  judge_2d_eval cur;
  judge_eval_2d_objective(ctx, j, psi, beta0, gam, tau, true, &cur);
  if (!is_finite_f64(cur.value)) return STATUS_ERR_NUMERICAL;

  for (int32_t it = 0; it < cfg->max_inner_iters; ++it) {
    /* KKT active-set check on gamma_j in [0, 1]: active if fixed, or on a boundary pointing outward. */
    const bool active = gamma_fixed || (gam <= cfg->eps_box && cur.grad_gamma <= 0.0) ||
                        (gam >= 1.0 - cfg->eps_box && cur.grad_gamma >= 0.0);
    /* Projected gradient norm ignores grad_gamma when the box constraint is active. */
    const double pg = max_f64(active ? 0.0 : fabs(cur.grad_gamma), fabs(cur.grad_tau));
    if (!is_finite_f64(pg)) return STATUS_ERR_NUMERICAL;
    if (pg < cfg->eps_grad) break;

    /* 1D Newton on tau_j when gamma_j is active/fixed; otherwise explicit 2x2 Newton solve
     * H_2d * [dg, dt]^T = [g_g, g_t]^T with a diagonal safeguard if det <= 0. */
    double dg = 0.0, dt = 0.0;
    if (active) {
      dt = cur.grad_tau / cur.neg_hess_tt; /* strictly positive curvature from Gamma prior */
    } else {
      const double det = cur.neg_hess_gg * cur.neg_hess_tt - cur.neg_hess_gt * cur.neg_hess_gt;
      if (det > 0.0 && is_finite_f64(det)) {
        dg = (cur.neg_hess_tt * cur.grad_gamma - cur.neg_hess_gt * cur.grad_tau) / det;
        dt = (cur.neg_hess_gg * cur.grad_tau - cur.neg_hess_gt * cur.grad_gamma) / det;
      } else {
        dg = cur.grad_gamma / cur.neg_hess_gg;
        dt = cur.grad_tau / cur.neg_hess_tt;
      }
    }

    /* Interior-point cap keeps tau_j > 0 (never halves past 0.5*tau in one step), then backtrack
     * with box projection onto gamma_j in [0, 1] until the 2D objective does not decrease. */
    double alpha = 1.0;
    if (dt < 0.0) alpha = min_f64(alpha, 0.5 * tau / fabs(dt));
    bool accepted = false;
    double g_new = gam, t_new = tau, f_new = cur.value;
    for (int32_t bt = 0; bt < cfg->max_backtracks; ++bt) {
      t_new = tau + alpha * dt;
      g_new = gamma_fixed ? 1.0 : clamp_f64(gam + alpha * dg, 0.0, 1.0);
      if (t_new > cfg->tau_floor) {
        judge_2d_eval trial;
        judge_eval_2d_objective(ctx, j, psi, beta0, g_new, t_new, false, &trial);
        f_new = trial.value;
        if (is_finite_f64(f_new) && f_new >= cur.value) {
          accepted = true;
          break;
        }
      }
      alpha *= 0.5;
    }
    if (!accepted) break;
    const double moved = max_f64(fabs(g_new - gam), fabs(t_new - tau));
    gam = g_new;
    tau = t_new;
    /* Re-evaluate gradient and Hessian at the accepted point for the next Newton step. */
    judge_eval_2d_objective(ctx, j, psi, beta0, gam, tau, true, &cur);
    if (!is_finite_f64(cur.value)) return STATUS_ERR_NUMERICAL;
    if (moved < cfg->eps_step) break;
  }
  *gamma_j = gam;
  *tau_j = tau;
  return STATUS_OK;
}

/**
 * @brief Fit the track ranking joint MAP model via alternating exact Newton.
 *
 * @param data               Room observations.
 * @param config             Model and optimizer hyperparameters.
 * @param is_phase1_snapshot When true, holds `gamma_j = 1` for judges with
 *                           fewer than `config->c_min_obs` comparisons.
 * @param[out] out           Caller-allocated result struct and output arrays.
 * @param scratch            8-byte aligned caller-provided scratch buffer.
 * @param scratch_bytes      Size of `scratch` in bytes.
 * @return A ::status_code value (`STATUS_OK` on success).
 */
int32_t track_fit(const track_data *data, const track_config *config, bool is_phase1_snapshot,
                  track_fit_result *out, void *scratch, size_t scratch_bytes) {
  int32_t st = track_validate_data_shape(data);
  if (st != STATUS_OK) return st;
  st = track_validate_config(config);
  if (st != STATUS_OK) return st;
  const int32_t n = data->n_projects, nj = data->n_judges;
  if (out == nullptr || (n > 0 && out->theta == nullptr) ||
      (nj > 0 && (out->gamma == nullptr || out->tau == nullptr)))
    return STATUS_ERR_INVALID_ARG;

  const size_t required = track_fit_scratch_bytes(n, nj, data->n_comparisons);
  if (required == SIZE_MAX) return STATUS_ERR_SIZE_OVERFLOW;
  st = validate_scratch_buffer(scratch, scratch_bytes, required);
  if (st != STATUS_OK) return st;

  scratch_arena arena;
  track_fit_scratch mem;
  scratch_arena_init(&arena, scratch);
  track_fit_scratch_layout(&arena, n, nj, data->n_comparisons, &mem);

  track_model_ctx ctx;
  st = track_model_ctx_init(data, config, &mem.ctx, &ctx);
  if (st != STATUS_OK) return st;

  /* Initialize at theta = 0, beta0 = 0, gamma_j = 1, tau_j = tau_0 = (a_tau - 1) / b_tau. */
  const double tau0 = (config->a_tau - 1.0) / config->b_tau;
  double *gamma = out->gamma, *tau = out->tau, *psi = mem.psi;
  for (int32_t i = 0; i < ctx.psi_dim; ++i) psi[i] = 0.0;
  for (int32_t j = 0; j < nj; ++j) {
    gamma[j] = 1.0;
    tau[j] = tau0;
  }
  double obj = track_map_objective(&ctx, psi, psi[n], gamma, tau);
  if (!is_finite_f64(obj)) return STATUS_ERR_NUMERICAL;

  /* Alternating exact Newton: Step A updates psi = [theta; beta0], Step B updates (gamma_j, tau_j). */
  int32_t iters = 0;
  bool converged = false;
  for (int32_t t = 0; t < config->max_outer_iters; ++t) {
    ++iters;
    for (int32_t i = 0; i < n; ++i) mem.theta_prev[i] = psi[i];

    st = optimize_psi_newton(&ctx, gamma, tau, &mem, &obj);
    if (st != STATUS_OK) return st;

    for (int32_t j = 0; j < nj; ++j) {
      st = optimize_judge_params_newton(&ctx, j, psi, is_phase1_snapshot, &gamma[j], &tau[j]);
      if (st != STATUS_OK) return st;
    }
    obj = track_map_objective(&ctx, psi, psi[n], gamma, tau);
    if (!is_finite_f64(obj)) return STATUS_ERR_NUMERICAL;

    double dmax = 0.0;
    for (int32_t i = 0; i < n; ++i) dmax = max_f64(dmax, fabs(psi[i] - mem.theta_prev[i]));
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
  return STATUS_OK;
}
