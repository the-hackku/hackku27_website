/**
 * @file track_model.c
 * @brief Shared track ranking likelihood (ordered logistic comparison likelihood,
 *        Plackett-Luce podium likelihood), input validation, and per-judge score
 *        and Hessian assembly used by track_fit() and track_uncertainty().
 */
#include "internal.h"

/**
 * @brief Evaluate the overflow-safe softplus `max(u, 0) + log(1 + exp(-|u|))`.
 *
 * @param u Real input.
 * @return Softplus value.
 */
static inline double softplus(double u) { return max_f64(u, 0.0) + log1p(exp(-fabs(u))); }

/**
 * @brief Evaluate the logistic sigmoid `1 / (1 + exp(-u))` without overflow.
 *
 * @param u Real input.
 * @return Sigmoid value in `(0, 1)`.
 */
static inline double sigmoid(double u) {
  /* Branch on sign of u so exp() only ever receives a non-positive argument (no overflow). */
  if (u >= 0.0) return 1.0 / (1.0 + exp(-u));
  const double e = exp(u);
  return e / (1.0 + e);
}

/**
 * @brief Evaluate `log(1 - exp(-tau))` without catastrophic cancellation for small `tau`.
 *
 * @param tau Positive threshold parameter.
 * @return `log(-expm1(-tau))`.
 */
static inline double log_one_minus_exp_neg(double tau) { return log(-expm1(-tau)); }

/**
 * @brief Evaluate the derivative `1 / expm1(tau)` of `log(1 - exp(-tau))`.
 *
 * @param tau Positive threshold parameter.
 * @return First derivative with respect to `tau`.
 */
static inline double inv_expm1(double tau) { return 1.0 / expm1(tau); }

/**
 * @brief Ordered logistic log-likelihood and partial derivatives in `(x, tau)`.
 */
typedef struct ordered_logistic_derivs {
  double l, dx, dxx, dt, dtt, dxt;
} ordered_logistic_derivs;

/**
 * @brief Evaluate the cancellation-free ordered logistic comparison log-likelihood.
 *
 * Uses `sp(u) - u = sp(-u)` for `r = +1` and `r = -1` to avoid `x - sp(x)`
 * cancellation at large `|x|`.
 *
 * @param x   Scaled latent advantage `gamma_j * (theta_a - theta_b + beta0)`.
 * @param tau Positive symmetric "Much vs. Slightly" threshold `tau_j`.
 * @param r   Comparison rating in `{-2, -1, +1, +2}`.
 * @return Log-likelihood value.
 */
static inline double ordered_logistic_loglik(double x, double tau, int32_t r) {
  switch (r) {
    /* Much Better (+2): log(sigma(x - tau)) = -sp(tau - x). */
    case 2: return -softplus(tau - x);
    /* Slightly Better (+1): x + log(1 - e^-tau) - sp(x) - sp(x - tau) = h(tau) - sp(-x) - sp(x - tau). */
    case 1: return log_one_minus_exp_neg(tau) - softplus(-x) - softplus(x - tau);
    /* Slightly Worse (-1): x + tau + log(1 - e^-tau) - sp(x + tau) - sp(x) = h(tau) - sp(-x - tau) - sp(x). */
    case -1: return log_one_minus_exp_neg(tau) - softplus(-x - tau) - softplus(x);
    /* Much Worse (-2): log(1 - sigma(x + tau)) = -sp(x + tau). */
    default: return -softplus(x + tau);
  }
}

/**
 * @brief Evaluate the ordered logistic log-likelihood and all first/second partial
 *        derivatives in `(x, tau)`.
 *
 * Evaluates complements `1 - sigma(u)` as `sigma(-u)` to preserve relative precision.
 *
 * @param x        Scaled latent advantage.
 * @param tau      Positive comparison threshold.
 * @param r        Comparison rating in `{-2, -1, +1, +2}`.
 * @param[out] out Populated value and partial derivatives.
 */
static inline void ordered_logistic_eval(double x, double tau, int32_t r,
                                         ordered_logistic_derivs *out) {
  out->l = ordered_logistic_loglik(x, tau, r);
  switch (r) {
    case 2: {
      /* Much Better (+2): P = sigma(x - tau), complement smc = 1 - sm = sigma(tau - x). */
      const double sm = sigmoid(x - tau), smc = sigmoid(tau - x);
      const double w = sm * smc; /* sigmoid variance sigma'(x - tau) */
      out->dx = smc;
      out->dxx = -w;
      out->dt = -smc;
      out->dtt = -w;
      out->dxt = w;
      break;
    }
    case 1: {
      /* Slightly Better (+1): P = sigma(x) - sigma(x - tau); h'(tau) = 1/expm1(tau), h'' = -h'(1 + h'). */
      const double s0 = sigmoid(x), s0c = sigmoid(-x);
      const double sm = sigmoid(x - tau), smc = sigmoid(tau - x);
      const double hp = inv_expm1(tau), hpp = -hp * (1.0 + hp);
      const double wm = sm * smc;
      out->dx = s0c - sm; /* (1 - s0) - sm */
      out->dxx = -(s0 * s0c) - wm;
      out->dt = hp + sm;
      out->dtt = hpp - wm;
      out->dxt = wm;
      break;
    }
    case -1: {
      /* Slightly Worse (-1): P = sigma(x + tau) - sigma(x); h'(tau) = 1/expm1(tau), h'' = -h'(1 + h'). */
      const double s0 = sigmoid(x), s0c = sigmoid(-x);
      const double sp = sigmoid(x + tau), spc = sigmoid(-x - tau);
      const double hp = inv_expm1(tau), hpp = -hp * (1.0 + hp);
      const double wp = sp * spc;
      out->dx = spc - s0; /* (1 - sp) - s0 */
      out->dxx = -wp - (s0 * s0c);
      out->dt = spc + hp; /* (1 - sp) + h' */
      out->dtt = hpp - wp;
      out->dxt = -wp;
      break;
    }
    default: {
      /* Much Worse (-2): P = 1 - sigma(x + tau) = sigma(-x - tau). */
      const double sp = sigmoid(x + tau), spc = sigmoid(-x - tau);
      const double w = sp * spc;
      out->dx = -sp;
      out->dxx = -w;
      out->dt = -sp;
      out->dtt = -w;
      out->dxt = -w;
      break;
    }
  }
}

/**
 * @brief Compute the Plackett-Luce softmax distribution over a judge's remaining
 *        risk set `V \ removed`.
 *
 * @param visited          Visited project indices `V_j` of length `n_visited`.
 * @param n_visited        Number of visited projects.
 * @param removed          Byte flags indexed by project id (non-zero if already placed).
 * @param theta            Project quality vector of length N.
 * @param gamma            Judge reliability weight.
 * @param[out] softmax_buf Softmax probabilities aligned with `visited` (0 if removed).
 * @param[out] mean_out    Optional softmax-weighted mean of `theta` (nullable).
 * @param[out] var_out     Optional softmax-weighted variance of `theta` (nullable).
 * @return Stabilized log-sum-exp `log sum_{q in R} exp(gamma * theta_q)`.
 */
static double plackett_luce_softmax_step(const int32_t *visited, int32_t n_visited,
                                         const uint8_t *removed, const double *theta, double gamma,
                                         double *softmax_buf, double *mean_out, double *var_out) {
  /* Find stabilizing maximum m = max_{q in R} (gamma * theta_q) to avoid exp() overflow. */
  double m = -DBL_MAX;
  for (int32_t i = 0; i < n_visited; ++i) {
    if (!removed[visited[i]]) m = max_f64(m, gamma * theta[visited[i]]);
  }
  /* Exponentiate shifted logits and accumulate partition function Z = sum_{q in R} exp(gamma*theta_q - m). */
  double z = 0.0;
  for (int32_t i = 0; i < n_visited; ++i) {
    if (removed[visited[i]]) {
      softmax_buf[i] = 0.0;
    } else {
      const double e = exp(gamma * theta[visited[i]] - m);
      softmax_buf[i] = e;
      z += e;
    }
  }
  /* Normalize into softmax probabilities s_q and compute E_s[theta] = sum_q s_q * theta_q. */
  const double inv = 1.0 / z;
  double mean = 0.0;
  for (int32_t i = 0; i < n_visited; ++i) {
    softmax_buf[i] *= inv;
    mean += softmax_buf[i] * theta[visited[i]];
  }
  if (mean_out) *mean_out = mean;
  /* Compute Var_s[theta] = sum_q s_q * (theta_q - E_s[theta])^2 when needed for d^2/dgamma^2. */
  if (var_out) {
    double s2 = 0.0;
    for (int32_t i = 0; i < n_visited; ++i) {
      const double dlt = theta[visited[i]] - mean;
      s2 += softmax_buf[i] * dlt * dlt;
    }
    *var_out = s2;
  }
  return m + log(z);
}

/**
 * @brief Evaluate judge `j`'s weighted Plackett-Luce podium log-likelihood and
 *        optional derivatives with respect to `gamma_j`.
 *
 * @param ctx    Track model context.
 * @param j      Judge index.
 * @param theta  Project quality vector of length N.
 * @param gamma  Judge reliability weight.
 * @param[out] d1 Optional first derivative with respect to `gamma` (nullable).
 * @param[out] d2 Optional second derivative with respect to `gamma` (nullable).
 * @return Weighted Plackett-Luce log-likelihood.
 */
static double podium_loglik_and_gamma_derivs(const track_model_ctx *ctx, int32_t j,
                                             const double *theta, double gamma, double *d1,
                                             double *d2) {
  const track_data *d = ctx->data;
  const int32_t *pod = d->podium_items + d->podium_offsets[j];
  const int32_t mj = judge_podium_count(ctx, j);
  const int32_t *v = d->visited_items + d->visited_offsets[j];
  const int32_t nv = d->visited_offsets[j + 1] - d->visited_offsets[j];
  const double w = ctx->cfg->podium_weight;
  double val = 0.0, g1 = 0.0, g2 = 0.0;
  /* Accumulate ell_pod,j = w * sum_{m=1}^{m_j} (gamma * theta_{pi_m} - logsumexp_{R_{j,m}}). */
  for (int32_t m = 0; m < mj; ++m) {
    double tbar = 0.0, var = 0.0;
    const double lse = plackett_luce_softmax_step(v, nv, ctx->removed, theta, gamma,
                                                  ctx->softmax_buf, d1 ? &tbar : nullptr,
                                                  d2 ? &var : nullptr);
    val += gamma * theta[pod[m]] - lse;
    g1 += theta[pod[m]] - tbar; /* d/dgamma of (gamma * theta_pi - lse) = theta_pi - E_s[theta] */
    g2 += var;                  /* -d^2/dgamma^2 of (-lse) = Var_s[theta] >= 0 */
    ctx->removed[pod[m]] = 1;   /* exclude placed project from subsequent risk sets */
  }
  /* Restore ctx->removed to all zeros for the next caller. */
  for (int32_t m = 0; m < mj; ++m) ctx->removed[pod[m]] = 0;
  if (d1) *d1 = w * g1;
  if (d2) *d2 = -w * g2;
  return w * val;
}

/**
 * @brief Reserve scratch slices needed by track_model_ctx_init().
 *
 * @param[in,out] arena Scratch arena.
 * @param n_projects    Number of projects N.
 * @param n_judges      Number of judges J.
 * @param n_comparisons Number of comparisons K.
 * @param[out] mem      Populated slice pointers.
 */
void track_model_scratch_layout(scratch_arena *arena, int32_t n_projects, int32_t n_judges,
                                int32_t n_comparisons, track_model_scratch *mem) {
  mem->visited_mark = scratch_arena_alloc(arena, (size_t)n_projects, sizeof(int32_t));
  mem->comp_offsets = scratch_arena_alloc(arena, (size_t)n_judges + 1u, sizeof(int32_t));
  mem->comp_index = scratch_arena_alloc(arena, (size_t)n_comparisons, sizeof(int32_t));
  mem->removed = scratch_arena_alloc(arena, (size_t)n_projects, sizeof(uint8_t));
  mem->softmax_buf = scratch_arena_alloc(arena, (size_t)n_projects, sizeof(double));
}

/**
 * @brief Validate dimensions and non-null array pointers of track_data.
 *
 * @param data Input room data.
 * @return `STATUS_OK` or an error ::status_code.
 */
int32_t track_validate_data_shape(const track_data *data) {
  if (data == nullptr) return STATUS_ERR_INVALID_ARG;
  if (data->n_projects < 0 || data->n_judges < 0 || data->n_comparisons < 0)
    return STATUS_ERR_INVALID_ARG;
  if (data->n_projects == INT32_MAX) return STATUS_ERR_SIZE_OVERFLOW;
  if (data->n_comparisons > 0 &&
      (!data->comp_judge || !data->comp_a || !data->comp_b || !data->comp_rating))
    return STATUS_ERR_INVALID_ARG;
  if (data->n_judges > 0 && (!data->visited_offsets || !data->podium_offsets))
    return STATUS_ERR_INVALID_ARG;
  return STATUS_OK;
}

/**
 * @brief Validate mathematical domain constraints of track_config.
 *
 * @param cfg Input configuration.
 * @return `STATUS_OK` or an error ::status_code.
 */
int32_t track_validate_config(const track_config *cfg) {
  if (cfg == nullptr) return STATUS_ERR_INVALID_ARG;
  const double vals[] = {cfg->lambda,    cfg->lambda_beta, cfg->podium_weight, cfg->sigma_gamma,
                         cfg->a_tau,     cfg->b_tau,       cfg->eps_outer,     cfg->eps_grad,
                         cfg->eps_step,  cfg->eps_box,     cfg->armijo_c1,     cfg->tau_floor};
  for (size_t i = 0; i < sizeof vals / sizeof vals[0]; ++i) {
    if (!is_finite_f64(vals[i])) return STATUS_ERR_INVALID_CONFIG;
  }
  if (!(cfg->lambda > 0.0) || !(cfg->lambda_beta > 0.0) || !(cfg->podium_weight >= 0.0) ||
      !(cfg->sigma_gamma > 0.0) || !(cfg->a_tau > 1.0) || !(cfg->b_tau > 0.0) ||
      !(cfg->eps_outer >= 0.0) || !(cfg->eps_grad >= 0.0) || !(cfg->eps_step >= 0.0) ||
      !(cfg->eps_box >= 0.0) || !(cfg->eps_box < 0.5) || !(cfg->armijo_c1 > 0.0) ||
      !(cfg->armijo_c1 < 1.0) || !(cfg->tau_floor > 0.0))
    return STATUS_ERR_INVALID_CONFIG;
  if (cfg->c_min_obs < 0 || cfg->max_outer_iters < 0 || cfg->max_inner_iters < 0 ||
      cfg->max_backtracks < 1)
    return STATUS_ERR_INVALID_CONFIG;
  if (!((cfg->a_tau - 1.0) / cfg->b_tau > cfg->tau_floor)) return STATUS_ERR_INVALID_CONFIG;
  return STATUS_OK;
}

/**
 * @brief Validate CSR offset monotonicity and non-null item pointer when non-empty.
 *
 * @param offsets Offset array of length `n_rows + 1`.
 * @param items   Flat item array of length `offsets[n_rows]`.
 * @param n_rows  Number of CSR rows.
 * @return `STATUS_OK` or `STATUS_ERR_INVALID_ARG`.
 */
static int32_t validate_csr_offsets(const int32_t *offsets, const int32_t *items, int32_t n_rows) {
  if (n_rows == 0) return STATUS_OK;
  if (offsets[0] != 0) return STATUS_ERR_INVALID_ARG;
  for (int32_t i = 0; i < n_rows; ++i) {
    if (offsets[i + 1] < offsets[i]) return STATUS_ERR_INVALID_ARG;
  }
  if (offsets[n_rows] > 0 && items == nullptr) return STATUS_ERR_INVALID_ARG;
  return STATUS_OK;
}

/**
 * @brief Validate comparison/podium indices and build the per-judge CSR index.
 *
 * @param data     Room observations.
 * @param cfg      Track model configuration.
 * @param mem      Allocated scratch slices.
 * @param[out] ctx Initialized track model context.
 * @return `STATUS_OK` or `STATUS_ERR_INVALID_ARG`.
 */
int32_t track_model_ctx_init(const track_data *data, const track_config *cfg,
                             const track_model_scratch *mem, track_model_ctx *ctx) {
  const int32_t n = data->n_projects, nj = data->n_judges, nk = data->n_comparisons;
  int32_t st = validate_csr_offsets(data->visited_offsets, data->visited_items, nj);
  if (st != STATUS_OK) return st;
  st = validate_csr_offsets(data->podium_offsets, data->podium_items, nj);
  if (st != STATUS_OK) return st;

  /* Validate comparisons and build a per-judge CSR index via 3-pass counting sort. */
  for (int32_t j = 0; j <= nj; ++j) mem->comp_offsets[j] = 0;
  for (int32_t k = 0; k < nk; ++k) {
    const int32_t j = data->comp_judge[k], a = data->comp_a[k], b = data->comp_b[k];
    const int32_t r = data->comp_rating[k];
    if (j < 0 || j >= nj || a < 0 || a >= n || b < 0 || b >= n || a == b)
      return STATUS_ERR_INVALID_ARG;
    if (r != -2 && r != -1 && r != 1 && r != 2) return STATUS_ERR_INVALID_ARG;
    mem->comp_offsets[j + 1] += 1;
  }
  for (int32_t j = 0; j < nj; ++j) mem->comp_offsets[j + 1] += mem->comp_offsets[j];
  /* Scatter comparison indices using comp_offsets[j] as write cursors, then shift back by 1. */
  for (int32_t k = 0; k < nk; ++k) {
    const int32_t j = data->comp_judge[k];
    mem->comp_index[mem->comp_offsets[j]++] = k;
  }
  for (int32_t j = nj; j > 0; --j) mem->comp_offsets[j] = mem->comp_offsets[j - 1];
  mem->comp_offsets[0] = 0;

  /* Stamp-based check: visited projects must be distinct in [0, N); podium items must be
   * distinct members of V_j (negating the stamp on first use catches podium duplicates). */
  for (int32_t p = 0; p < n; ++p) mem->visited_mark[p] = 0;
  for (int32_t j = 0; j < nj; ++j) {
    const int32_t stamp = j + 1;
    for (int32_t i = data->visited_offsets[j]; i < data->visited_offsets[j + 1]; ++i) {
      const int32_t p = data->visited_items[i];
      if (p < 0 || p >= n || mem->visited_mark[p] == stamp) return STATUS_ERR_INVALID_ARG;
      mem->visited_mark[p] = stamp;
    }
    for (int32_t i = data->podium_offsets[j]; i < data->podium_offsets[j + 1]; ++i) {
      const int32_t p = data->podium_items[i];
      if (p < 0 || p >= n || mem->visited_mark[p] != stamp) return STATUS_ERR_INVALID_ARG;
      mem->visited_mark[p] = -stamp;
    }
  }

  for (int32_t p = 0; p < n; ++p) {
    mem->removed[p] = 0;
    mem->softmax_buf[p] = 0.0;
  }
  ctx->data = data;
  ctx->cfg = cfg;
  ctx->n_projects = n;
  ctx->n_judges = nj;
  ctx->n_comparisons = nk;
  ctx->psi_dim = n + 1;
  ctx->comp_offsets = mem->comp_offsets;
  ctx->comp_index = mem->comp_index;
  ctx->removed = mem->removed;
  ctx->softmax_buf = mem->softmax_buf;
  return STATUS_OK;
}

/**
 * @brief Evaluate judge `j`'s data log-likelihood (comparisons + podium, without priors).
 *
 * @param ctx   Track model context.
 * @param j     Judge index.
 * @param theta Project quality vector of length N.
 * @param beta0 Order-drift intercept.
 * @param gamma Judge reliability weight.
 * @param tau   Judge comparison threshold.
 * @return Judge data log-likelihood.
 */
static double judge_data_loglik(const track_model_ctx *ctx, int32_t j, const double *theta,
                                double beta0, double gamma, double tau) {
  const track_data *d = ctx->data;
  double s = 0.0;
  for (int32_t i = ctx->comp_offsets[j]; i < ctx->comp_offsets[j + 1]; ++i) {
    const int32_t k = ctx->comp_index[i];
    const double dk = theta[d->comp_a[k]] - theta[d->comp_b[k]] + beta0;
    s += ordered_logistic_loglik(gamma * dk, tau, d->comp_rating[k]);
  }
  if (judge_podium_count(ctx, j) > 0)
    s += podium_loglik_and_gamma_derivs(ctx, j, theta, gamma, nullptr, nullptr);
  return s;
}

/**
 * @brief Evaluate the unnormalized log-prior for a single judge's `(gamma_j, tau_j)`.
 *
 * @param cfg   Track model configuration.
 * @param gamma Judge reliability weight.
 * @param tau   Judge comparison threshold.
 * @return Gaussian prior on `gamma` plus Gamma prior on `tau`.
 */
static inline double judge_prior_logpdf(const track_config *cfg, double gamma, double tau) {
  const double om = 1.0 - gamma;
  return -om * om / (2.0 * cfg->sigma_gamma * cfg->sigma_gamma) + (cfg->a_tau - 1.0) * log(tau) -
         cfg->b_tau * tau;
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
double track_map_objective(const track_model_ctx *ctx, const double *theta, double beta0,
                           const double *gamma, const double *tau) {
  const track_config *cfg = ctx->cfg;
  double s = 0.0;
  for (int32_t j = 0; j < ctx->n_judges; ++j) {
    s += judge_data_loglik(ctx, j, theta, beta0, gamma[j], tau[j]);
    s += judge_prior_logpdf(cfg, gamma[j], tau[j]);
  }
  double t2 = 0.0;
  for (int32_t p = 0; p < ctx->n_projects; ++p) t2 += theta[p] * theta[p];
  return s - 0.5 * cfg->lambda * t2 - 0.5 * cfg->lambda_beta * beta0 * beta0;
}

/**
 * @brief Map a global parameter index through an optional local index table.
 *
 * @param map Global-to-local map, or `nullptr` for the identity map.
 * @param i   Global parameter index.
 * @return Mapped index.
 */
static inline int32_t map_param_index(const int32_t *map, int32_t i) { return map ? map[i] : i; }

/**
 * @brief Accumulate judge `j`'s data score and negative Hessian into `g` and `h`.
 *
 * @param ctx        Track model context.
 * @param j          Judge index.
 * @param theta      Project qualities of length N.
 * @param beta0      Order-drift intercept.
 * @param gamma      Judge reliability weight.
 * @param tau        Judge comparison threshold.
 * @param map        Optional global-to-local index map (nullable).
 * @param[in,out] g  Gradient accumulator of length `ld`.
 * @param[in,out] h  Row-major `ld x ld` negative Hessian accumulator (both triangles).
 * @param ld         Leading dimension of `g` and `h`.
 */
void judge_accumulate_score_and_hessian(const track_model_ctx *ctx, int32_t j, const double *theta,
                                        double beta0, double gamma, double tau, const int32_t *map,
                                        double *g, double *h, int32_t ld) {
  const track_data *d = ctx->data;
  const size_t sld = (size_t)ld;
  const int32_t ib = map_param_index(map, ctx->n_projects);

  /* Ordered logistic comparisons: x_k = gamma_j * (theta_a - theta_b + beta0).
   * Chain rule gives grad += (gamma * dl/dx) * sv and H += (-gamma^2 * d^2l/dx^2) * (sv sv^T)
   * on the 3-element support (theta_a, theta_b, beta0) with sign vector sv = (+1, -1, +1). */
  for (int32_t i = ctx->comp_offsets[j]; i < ctx->comp_offsets[j + 1]; ++i) {
    const int32_t k = ctx->comp_index[i];
    const int32_t a = d->comp_a[k], b = d->comp_b[k];
    const double dk = theta[a] - theta[b] + beta0;
    ordered_logistic_derivs o;
    ordered_logistic_eval(gamma * dk, tau, d->comp_rating[k], &o);
    const double gk = gamma * o.dx;
    const double hk = -gamma * gamma * o.dxx;
    const int32_t idx[3] = {map_param_index(map, a), map_param_index(map, b), ib};
    const double sv[3] = {1.0, -1.0, 1.0};
    for (int u = 0; u < 3; ++u) {
      g[idx[u]] += gk * sv[u];
      for (int w = 0; w < 3; ++w) h[(size_t)idx[u] * sld + (size_t)idx[w]] += hk * sv[u] * sv[w];
    }
  }

  /* Plackett-Luce podium: each rank m contributes w*gamma*(e_pi - s) to grad_theta and
   * w*gamma^2*(diag(s) - s s^T) to the negative Hessian over the remaining risk set R_{j,m}. */
  const int32_t mj = judge_podium_count(ctx, j);
  if (mj == 0) return;
  const int32_t *pod = d->podium_items + d->podium_offsets[j];
  const int32_t *v = d->visited_items + d->visited_offsets[j];
  const int32_t nv = d->visited_offsets[j + 1] - d->visited_offsets[j];
  const double w = ctx->cfg->podium_weight;
  const double wg = w * gamma, wg2 = w * gamma * gamma;
  double *soft = ctx->softmax_buf;
  for (int32_t m = 0; m < mj; ++m) {
    (void)plackett_luce_softmax_step(v, nv, ctx->removed, theta, gamma, soft, nullptr, nullptr);
    g[map_param_index(map, pod[m])] += wg;
    for (int32_t x = 0; x < nv; ++x) {
      if (ctx->removed[v[x]]) continue;
      const int32_t ix = map_param_index(map, v[x]);
      const double sx = soft[x];
      g[ix] -= wg * sx;
      double *row = h + (size_t)ix * sld;
      row[ix] += wg2 * sx; /* diagonal term w*gamma^2 * s_x */
      for (int32_t y = 0; y < nv; ++y) {
        if (ctx->removed[v[y]]) continue;
        row[map_param_index(map, v[y])] -= wg2 * sx * soft[y]; /* outer-product term -w*gamma^2 * s_x s_y */
      }
    }
    ctx->removed[pod[m]] = 1;
  }
  for (int32_t m = 0; m < mj; ++m) ctx->removed[pod[m]] = 0;
}

/**
 * @brief Collect the active parameter support indices touched by judge `j`.
 *
 * @param ctx                    Track model context.
 * @param j                      Judge index.
 * @param[in,out] global_to_local Map of length `N + 1` initialized to `-1`.
 * @param[out] support            Output array of global parameter indices.
 * @return Number of indices in the support.
 */
int32_t judge_collect_parameter_support(const track_model_ctx *ctx, int32_t j,
                                        int32_t *global_to_local, int32_t *support) {
  const track_data *d = ctx->data;
  int32_t s = 0;
  global_to_local[ctx->n_projects] = s;
  support[s++] = ctx->n_projects;
  for (int32_t i = ctx->comp_offsets[j]; i < ctx->comp_offsets[j + 1]; ++i) {
    const int32_t k = ctx->comp_index[i];
    const int32_t ends[2] = {d->comp_a[k], d->comp_b[k]};
    for (int e = 0; e < 2; ++e) {
      if (global_to_local[ends[e]] < 0) {
        global_to_local[ends[e]] = s;
        support[s++] = ends[e];
      }
    }
  }
  if (judge_podium_count(ctx, j) > 0) {
    for (int32_t i = d->visited_offsets[j]; i < d->visited_offsets[j + 1]; ++i) {
      const int32_t p = d->visited_items[i];
      if (global_to_local[p] < 0) {
        global_to_local[p] = s;
        support[s++] = p;
      }
    }
  }
  return s;
}

/**
 * @brief Reset entries modified by judge_collect_parameter_support() back to `-1`.
 *
 * @param[out] global_to_local Map to clear.
 * @param support              Support indices previously returned.
 * @param support_size         Number of entries in `support`.
 */
void judge_reset_parameter_support(int32_t *global_to_local, const int32_t *support,
                                   int32_t support_size) {
  for (int32_t i = 0; i < support_size; ++i) global_to_local[support[i]] = -1;
}

/**
 * @brief Evaluate judge `j`'s 2D objective (likelihood + priors) in `(gamma_j, tau_j)`.
 *
 * @param ctx      Track model context.
 * @param j        Judge index.
 * @param theta    Project qualities of length N.
 * @param beta0    Order-drift intercept.
 * @param gamma    Judge reliability weight.
 * @param tau      Judge comparison threshold.
 * @param derivs   When true, also compute first and second partial derivatives.
 * @param[out] out Populated evaluation struct.
 */
void judge_eval_2d_objective(const track_model_ctx *ctx, int32_t j, const double *theta,
                             double beta0, double gamma, double tau, bool derivs,
                             judge_2d_eval *out) {
  const track_data *d = ctx->data;
  const track_config *cfg = ctx->cfg;
  const double inv_s2 = 1.0 / (cfg->sigma_gamma * cfg->sigma_gamma);
  if (!derivs) {
    out->value =
        judge_data_loglik(ctx, j, theta, beta0, gamma, tau) + judge_prior_logpdf(cfg, gamma, tau);
    return;
  }
  double f = 0.0, gg = 0.0, gt = 0.0, hgg = 0.0, hgt = 0.0, htt = 0.0;
  /* Comparison terms: chain rule for x_k = gamma_j * d_k gives
   *   df/dgamma  += d_k * dl/dx,       -d^2f/dgamma^2  -= d_k^2 * d^2l/dx^2,
   *   df/dtau    += dl/dtau,           -d^2f/dtau^2    -= d^2l/dtau^2,
   *   -d^2f/dgdt -= d_k * d^2l/dxdtau. */
  for (int32_t i = ctx->comp_offsets[j]; i < ctx->comp_offsets[j + 1]; ++i) {
    const int32_t k = ctx->comp_index[i];
    const double dk = theta[d->comp_a[k]] - theta[d->comp_b[k]] + beta0;
    ordered_logistic_derivs o;
    ordered_logistic_eval(gamma * dk, tau, d->comp_rating[k], &o);
    f += o.l;
    gg += dk * o.dx;
    gt += o.dt;
    hgg -= dk * dk * o.dxx;
    hgt -= dk * o.dxt;
    htt -= o.dtt;
  }
  /* Podium depends only on gamma_j (not tau_j). */
  if (judge_podium_count(ctx, j) > 0) {
    double p1 = 0.0, p2 = 0.0;
    f += podium_loglik_and_gamma_derivs(ctx, j, theta, gamma, &p1, &p2);
    gg += p1;
    hgg -= p2;
  }
  /* Add Gaussian prior -(1 - gamma)^2 / (2 sigma_gamma^2) and Gamma prior (a_tau - 1) log(tau) - b_tau * tau. */
  f += judge_prior_logpdf(cfg, gamma, tau);
  gg += (1.0 - gamma) * inv_s2;
  hgg += inv_s2;
  gt += (cfg->a_tau - 1.0) / tau - cfg->b_tau;
  htt += (cfg->a_tau - 1.0) / (tau * tau);
  out->value = f;
  out->grad_gamma = gg;
  out->grad_tau = gt;
  out->neg_hess_gg = hgg;
  out->neg_hess_gt = hgt;
  out->neg_hess_tt = htt;
}
