/**
 * @file uncertainty.c
 * @brief Calibrated uncertainty (judge-clustered variance inflation `phi` and
 *        tempered Laplace covariance), Monte Carlo Top-K probabilities, and
 *        adaptive finalist shortlist selection (see `docs/judging.md`,
 *        "Calibrated Uncertainty" and "Shortlist Selection").
 *
 * Per-judge information `H_j` is supported on the local index set `S_j`. With
 * `B_j = L^{-1}[:, S_j]` and `Hs = H_j[S_j, S_j]`:
 * - `G = B_j^T B_j`, `W = B_j^T D B_j`, `D = I - L^{-1} Lambda L^{-T}`
 * - `||L^{-1} g_j||^2 = gs^T G gs`
 * - `tr(M_j) = tr(Hs G)`, `||M_j||_F^2 = tr((Hs G)^2)`, `tr(M_j^2 D) = tr(Hs G Hs W)`
 * reducing the trace evaluation from O(P^3) to O(P^2 s_j) per judge.
 */
#include "internal.h"

/**
 * @brief Populate an uncertainty_config struct with the tuned defaults from `docs/judging.md`.
 *
 * @param[out] out Target configuration struct (no-op if NULL).
 */
void uncertainty_config_default(uncertainty_config *out) {
  if (out == nullptr) return;
  *out = (uncertainty_config){
      .phi_max = 2.5,
      .eps_den = 1e-12,
      .capture_threshold = 0.95,
      .mc_draws = 4000,
      .k_top = 3,
      .shortlist_min = 4,
      .shortlist_max = 5,
  };
}

/**
 * @brief Scratch slices required by track_uncertainty().
 */
typedef struct uncertainty_scratch {
  track_model_scratch ctx;
  double *grad;
  double *hdata;
  double *chol_factor;
  double *chol_inv;
  double *hat_matrix;
  int32_t *global_to_local;
  int32_t *support;
  double *local_grad;
  double *local_hess;
  double *gram_matrix;
  double *weighted_gram;
  double *hs_gram;
  double *hs_weighted;
  double *mc_sample;
  int32_t *best_idx;
  double *best_val;
  int32_t *sort_tmp;
} uncertainty_scratch;

/**
 * @brief Reserve scratch slices for track_uncertainty() from an arena.
 *
 * @param[in,out] arena Scratch arena.
 * @param n_projects    Number of projects N.
 * @param n_judges      Number of judges J.
 * @param n_comparisons Number of comparisons K.
 * @param[out] mem      Populated scratch slice pointers.
 */
static void uncertainty_scratch_layout(scratch_arena *arena, int32_t n_projects, int32_t n_judges,
                                       int32_t n_comparisons, uncertainty_scratch *mem) {
  const size_t p = (size_t)n_projects + 1u;
  size_t pp = 0;
  if (!checked_mul_size((int64_t)p, (int64_t)p, &pp)) arena->overflow = true;
  track_model_scratch_layout(arena, n_projects, n_judges, n_comparisons, &mem->ctx);
  mem->grad = scratch_arena_alloc(arena, p, sizeof(double));
  mem->hdata = scratch_arena_alloc(arena, pp, sizeof(double));
  mem->chol_factor = scratch_arena_alloc(arena, pp, sizeof(double));
  mem->chol_inv = scratch_arena_alloc(arena, pp, sizeof(double));
  mem->hat_matrix = scratch_arena_alloc(arena, pp, sizeof(double));
  mem->global_to_local = scratch_arena_alloc(arena, p, sizeof(int32_t));
  mem->support = scratch_arena_alloc(arena, p, sizeof(int32_t));
  mem->local_grad = scratch_arena_alloc(arena, p, sizeof(double));
  mem->local_hess = scratch_arena_alloc(arena, pp, sizeof(double));
  mem->gram_matrix = scratch_arena_alloc(arena, pp, sizeof(double));
  mem->weighted_gram = scratch_arena_alloc(arena, pp, sizeof(double));
  mem->hs_gram = scratch_arena_alloc(arena, pp, sizeof(double));
  mem->hs_weighted = scratch_arena_alloc(arena, pp, sizeof(double));
  mem->mc_sample = scratch_arena_alloc(arena, p, sizeof(double));
  mem->best_idx = scratch_arena_alloc(arena, (size_t)n_projects, sizeof(int32_t));
  mem->best_val = scratch_arena_alloc(arena, (size_t)n_projects, sizeof(double));
  mem->sort_tmp = scratch_arena_alloc(arena, (size_t)n_projects, sizeof(int32_t));
}

/**
 * @brief Compute the exact scratch buffer size in bytes required by track_uncertainty().
 *
 * @param n_projects    Number of projects N.
 * @param n_judges      Number of judges J.
 * @param n_comparisons Number of comparisons K.
 * @return Required scratch size in bytes, or `SIZE_MAX` on invalid dimensions or overflow.
 */
size_t track_uncertainty_scratch_bytes(int32_t n_projects, int32_t n_judges,
                                       int32_t n_comparisons) {
  if (n_projects < 0 || n_judges < 0 || n_comparisons < 0 || n_projects == INT32_MAX)
    return SIZE_MAX;
  scratch_arena arena;
  uncertainty_scratch mem;
  scratch_arena_init(&arena, nullptr);
  uncertainty_scratch_layout(&arena, n_projects, n_judges, n_comparisons, &mem);
  return arena.overflow ? SIZE_MAX : arena.used;
}

/**
 * @brief Validate mathematical domain constraints of uncertainty_config.
 *
 * @param cfg Input uncertainty configuration.
 * @return `STATUS_OK` or an error ::status_code.
 */
static int32_t uncertainty_validate_config(const uncertainty_config *cfg) {
  if (cfg == nullptr) return STATUS_ERR_INVALID_ARG;
  if (!is_finite_f64(cfg->phi_max) || !is_finite_f64(cfg->eps_den) ||
      !is_finite_f64(cfg->capture_threshold))
    return STATUS_ERR_INVALID_CONFIG;
  if (!(cfg->phi_max >= 1.0) || !(cfg->eps_den >= 0.0) || !(cfg->capture_threshold > 0.0) ||
      !(cfg->capture_threshold <= 1.0))
    return STATUS_ERR_INVALID_CONFIG;
  if (cfg->mc_draws < 1 || cfg->k_top < 1 || cfg->shortlist_min < 1 ||
      cfg->shortlist_max < cfg->shortlist_min)
    return STATUS_ERR_INVALID_CONFIG;
  return STATUS_OK;
}

/**
 * @brief Validate fitted parameter arrays and bounds in track_fit_result.
 *
 * @param fit        Fitted track parameters.
 * @param n_projects Number of projects N.
 * @param n_judges   Number of judges J.
 * @return `STATUS_OK` or `STATUS_ERR_INVALID_ARG`.
 */
static int32_t uncertainty_validate_fit(const track_fit_result *fit, int32_t n_projects,
                                        int32_t n_judges) {
  if (fit == nullptr) return STATUS_ERR_INVALID_ARG;
  if ((n_projects > 0 && fit->theta == nullptr) ||
      (n_judges > 0 && (fit->gamma == nullptr || fit->tau == nullptr)))
    return STATUS_ERR_INVALID_ARG;
  if (!is_finite_f64(fit->beta0)) return STATUS_ERR_INVALID_ARG;
  for (int32_t p = 0; p < n_projects; ++p) {
    if (!is_finite_f64(fit->theta[p])) return STATUS_ERR_INVALID_ARG;
  }
  for (int32_t j = 0; j < n_judges; ++j) {
    const double g = fit->gamma[j], t = fit->tau[j];
    if (!(g >= 0.0 && g <= 1.0) || !(t > 0.0) || !is_finite_f64(t)) return STATUS_ERR_INVALID_ARG;
  }
  return STATUS_OK;
}

/**
 * @brief Form the scaled precision matrix `out = scale * hdata + Lambda`.
 *
 * @param hdata       Data negative Hessian of size `psi_dim x psi_dim`.
 * @param scale       Data precision multiplier (`1.0` or `1.0 / phi`).
 * @param lambda      Prior precision on `theta`.
 * @param lambda_beta Prior precision on `beta0`.
 * @param psi_dim     Matrix dimension `N + 1`.
 * @param[out] out    Output precision matrix of size `psi_dim x psi_dim`.
 */
static void build_tempered_precision(const double *hdata, double scale, double lambda,
                                     double lambda_beta, int32_t psi_dim, double *out) {
  const size_t pp = (size_t)psi_dim * (size_t)psi_dim;
  for (size_t i = 0; i < pp; ++i) out[i] = hdata[i] * scale;
  for (int32_t i = 0; i < psi_dim; ++i)
    out[(size_t)i * (size_t)psi_dim + (size_t)i] += (i == psi_dim - 1) ? lambda_beta : lambda;
}

/**
 * @brief Comparator context for shortlist candidate ordering.
 */
typedef struct shortlist_sort_ctx {
  const double *q;
  const double *theta;
} shortlist_sort_ctx;

/**
 * @brief Order shortlist candidates by descending `q`, descending `theta`, then ascending index.
 *
 * @param a    First project index.
 * @param b    Second project index.
 * @param vctx Pointer to shortlist_sort_ctx.
 * @return Negative if `a` ranks ahead of `b`, positive if `b` ranks ahead of `a`, 0 if equal.
 */
static int compare_shortlist_candidates(int32_t a, int32_t b, const void *vctx) {
  const shortlist_sort_ctx *c = vctx;
  if (c->q[a] != c->q[b]) return c->q[a] > c->q[b] ? -1 : 1;
  if (c->theta[a] != c->theta[b]) return c->theta[a] > c->theta[b] ? -1 : 1;
  return a < b ? -1 : (a > b ? 1 : 0);
}

/**
 * @brief Compute the numerator and denominator of the judge-clustered composite-likelihood
 *        variance inflation factor `phi`.
 *
 * Requires `mem->chol_factor` to hold `L` (Cholesky of `H_data + Lambda`). Overwrites
 * `mem->chol_factor` and `mem->chol_inv` as working storage.
 *
 * @param ctx         Track model context.
 * @param fit         Fitted track parameters.
 * @param mem         Uncertainty scratch buffers.
 * @param[out] num_out Numerator `sum_j ||L^{-1} g_j||^2`.
 * @param[out] den_out Denominator `sum_j tr(M_j - M_j(2I - D)M_j)`.
 * @return `STATUS_OK` or `STATUS_ERR_NUMERICAL`.
 */
static int32_t compute_variance_inflation_terms(const track_model_ctx *ctx,
                                                const track_fit_result *fit,
                                                const uncertainty_scratch *mem, double *num_out,
                                                double *den_out) {
  const track_config *cfg = ctx->cfg;
  const int32_t p = ctx->psi_dim;
  const size_t sp = (size_t)p;
  double *linv = mem->chol_inv, *dm = mem->hat_matrix;

  invert_lower_triangular(mem->chol_factor, p, linv);

  /* Form D = sum_j M_j = L^{-1} H_data L^{-T} via the exact identity D = I - L^{-1} Lambda L^{-T}
   * (since H = H_data + Lambda = L L^T). Because L^{-1} is lower triangular, rows a and b <= a
   * only overlap for column indices r <= b. */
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

  for (int32_t i = 0; i < p; ++i) mem->global_to_local[i] = -1;
  double num = 0.0, den = 0.0;
  /* Reuse chol_factor storage for DB = D * B_j (P x s) now that L^{-1} has been formed. */
  double *db = mem->chol_factor;

  for (int32_t j = 0; j < ctx->n_judges; ++j) {
    /* Judges with no observations have g_j = 0 and H_j = 0 and contribute nothing to phi. */
    if (judge_comparison_count(ctx, j) == 0 && judge_podium_count(ctx, j) == 0) continue;

    /* Restrict judge j's score g_j and negative Hessian H_j to its local support S_j (size s). */
    const int32_t s = judge_collect_parameter_support(ctx, j, mem->global_to_local, mem->support);
    const size_t ss = (size_t)s;
    const int32_t *sup = mem->support;
    for (int32_t i = 0; i < s; ++i) mem->local_grad[i] = 0.0;
    for (size_t i = 0; i < ss * ss; ++i) mem->local_hess[i] = 0.0;
    judge_accumulate_score_and_hessian(ctx, j, fit->theta, fit->beta0, fit->gamma[j], fit->tau[j],
                                       mem->global_to_local, mem->local_grad, mem->local_hess, s);
    judge_reset_parameter_support(mem->global_to_local, sup, s);

    /* G = B_j^T B_j (symmetric s x s), where B_j = L^{-1}[:, S_j]. Since L^{-1} is lower
     * triangular, column sup[i] is zero above row sup[i], so the inner product starts at max(sup[i], sup[k]). */
    for (int32_t i = 0; i < s; ++i) {
      for (int32_t k = 0; k <= i; ++k) {
        const int32_t r0 = sup[i] > sup[k] ? sup[i] : sup[k];
        double acc = 0.0;
        for (int32_t r = r0; r < p; ++r)
          acc += linv[(size_t)r * sp + (size_t)sup[i]] * linv[(size_t)r * sp + (size_t)sup[k]];
        mem->gram_matrix[(size_t)i * ss + (size_t)k] = acc;
        mem->gram_matrix[(size_t)k * ss + (size_t)i] = acc;
      }
    }
    /* DB = D * B_j (P x s), exploiting L^{-1}[t, sup[i]] == 0 for t < sup[i]. */
    for (int32_t r = 0; r < p; ++r) {
      const double *drow = dm + (size_t)r * sp;
      for (int32_t i = 0; i < s; ++i) {
        double acc = 0.0;
        for (int32_t t = sup[i]; t < p; ++t) acc += drow[t] * linv[(size_t)t * sp + (size_t)sup[i]];
        db[(size_t)r * ss + (size_t)i] = acc;
      }
    }
    /* W = B_j^T (D * B_j) (symmetric s x s). */
    for (int32_t i = 0; i < s; ++i) {
      for (int32_t k = 0; k <= i; ++k) {
        double acc = 0.0;
        for (int32_t r = sup[i]; r < p; ++r)
          acc += linv[(size_t)r * sp + (size_t)sup[i]] * db[(size_t)r * ss + (size_t)k];
        mem->weighted_gram[(size_t)i * ss + (size_t)k] = acc;
        mem->weighted_gram[(size_t)k * ss + (size_t)i] = acc;
      }
    }
    /* Small s x s products X = Hs * G and Y = Hs * W for cyclic trace evaluation. */
    for (int32_t i = 0; i < s; ++i) {
      for (int32_t k = 0; k < s; ++k) {
        double ax = 0.0, ay = 0.0;
        for (int32_t t = 0; t < s; ++t) {
          const double h = mem->local_hess[(size_t)i * ss + (size_t)t];
          ax += h * mem->gram_matrix[(size_t)t * ss + (size_t)k];
          ay += h * mem->weighted_gram[(size_t)t * ss + (size_t)k];
        }
        mem->hs_gram[(size_t)i * ss + (size_t)k] = ax;
        mem->hs_weighted[(size_t)i * ss + (size_t)k] = ay;
      }
    }
    /* Evaluate per-judge numerator ||L^{-1} g_j||^2 = gs^T G gs and denominator
     * tr(M_j - M_j(2I - D)M_j) = tr(X) - 2*tr(X^2) + tr(X Y). */
    double quad = 0.0, tr_m = 0.0, fro2 = 0.0, tr_m2d = 0.0;
    for (int32_t i = 0; i < s; ++i) {
      double gi = 0.0;
      for (int32_t k = 0; k < s; ++k)
        gi += mem->gram_matrix[(size_t)i * ss + (size_t)k] * mem->local_grad[k];
      quad += mem->local_grad[i] * gi;
      tr_m += mem->hs_gram[(size_t)i * ss + (size_t)i];
      for (int32_t k = 0; k < s; ++k) {
        const double xik = mem->hs_gram[(size_t)i * ss + (size_t)k];
        fro2 += xik * mem->hs_gram[(size_t)k * ss + (size_t)i];
        tr_m2d += xik * mem->hs_weighted[(size_t)k * ss + (size_t)i];
      }
    }
    num += quad;
    den += tr_m - 2.0 * fro2 + tr_m2d;
  }
  if (!is_finite_f64(num) || !is_finite_f64(den)) return STATUS_ERR_NUMERICAL;
  *num_out = num;
  *den_out = den;
  return STATUS_OK;
}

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
int32_t track_uncertainty(const track_data *data, const track_config *track_config,
                          const uncertainty_config *config, const track_fit_result *fit,
                          bool compute_phi, uint64_t seed, uncertainty_result *out, void *scratch,
                          size_t scratch_bytes) {
  int32_t st = track_validate_data_shape(data);
  if (st != STATUS_OK) return st;
  st = track_validate_config(track_config);
  if (st != STATUS_OK) return st;
  st = uncertainty_validate_config(config);
  if (st != STATUS_OK) return st;
  const int32_t n = data->n_projects, nj = data->n_judges;
  st = uncertainty_validate_fit(fit, n, nj);
  if (st != STATUS_OK) return st;
  if (out == nullptr ||
      (n > 0 && (out->sigma == nullptr || out->q == nullptr || out->order == nullptr)))
    return STATUS_ERR_INVALID_ARG;

  const size_t required = track_uncertainty_scratch_bytes(n, nj, data->n_comparisons);
  if (required == SIZE_MAX) return STATUS_ERR_SIZE_OVERFLOW;
  st = validate_scratch_buffer(scratch, scratch_bytes, required);
  if (st != STATUS_OK) return st;

  scratch_arena arena;
  uncertainty_scratch mem;
  scratch_arena_init(&arena, scratch);
  uncertainty_scratch_layout(&arena, n, nj, data->n_comparisons, &mem);
  track_model_ctx ctx;
  st = track_model_ctx_init(data, track_config, &mem.ctx, &ctx);
  if (st != STATUS_OK) return st;

  const int32_t p = ctx.psi_dim;
  const size_t sp = (size_t)p, pp = sp * sp;
  const double lam = track_config->lambda, lamb = track_config->lambda_beta;

  /* Step 1: Assemble the total data negative Hessian H_data = sum_j H_j at the MAP estimate. */
  for (size_t i = 0; i < pp; ++i) mem.hdata[i] = 0.0;
  for (int32_t i = 0; i < p; ++i) mem.grad[i] = 0.0;
  for (int32_t j = 0; j < nj; ++j)
    judge_accumulate_score_and_hessian(&ctx, j, fit->theta, fit->beta0, fit->gamma[j], fit->tau[j],
                                       nullptr, mem.grad, mem.hdata, p);
  for (size_t i = 0; i < pp; ++i) {
    if (!is_finite_f64(mem.hdata[i])) return STATUS_ERR_NUMERICAL;
  }

  /* Step 2: Judge-clustered composite-likelihood variance inflation phi = clamp(num / den, 1, phi_max).
   * Skipped (phi = 1) when compute_phi is false (e.g., Phase 1 snapshots before podiums exist). */
  double phi = 1.0, num = 0.0, den = 0.0;
  if (compute_phi) {
    build_tempered_precision(mem.hdata, 1.0, lam, lamb, p, mem.chol_factor);
    if (!cholesky_decompose(mem.chol_factor, p)) return STATUS_ERR_CHOLESKY_FAILED;
    st = compute_variance_inflation_terms(&ctx, fit, &mem, &num, &den);
    if (st != STATUS_OK) return st;
    if (den > config->eps_den && num > 0.0) phi = clamp_f64(num / den, 1.0, config->phi_max);
  }

  /* Step 3: Form tempered Laplace precision H_temp = H_data / phi + Lambda = L_temp L_temp^T,
   * then extract the N x N project covariance submatrix Sigma = (L_temp^{-T} L_temp^{-1})[0:N, 0:N].
   * Lower-triangularity of L_temp^{-1} means (ia, ib) with ib <= ia only sums over r >= ia. */
  build_tempered_precision(mem.hdata, 1.0 / phi, lam, lamb, p, mem.chol_factor);
  if (!cholesky_decompose(mem.chol_factor, p)) return STATUS_ERR_CHOLESKY_FAILED;
  invert_lower_triangular(mem.chol_factor, p, mem.chol_inv);
  for (int32_t ia = 0; ia < n; ++ia) {
    for (int32_t ib = 0; ib <= ia; ++ib) {
      double acc = 0.0;
      for (int32_t r = ia; r < p; ++r)
        acc += mem.chol_inv[(size_t)r * sp + (size_t)ia] *
               mem.chol_inv[(size_t)r * sp + (size_t)ib];
      if (!is_finite_f64(acc)) return STATUS_ERR_NUMERICAL;
      out->sigma[(size_t)ia * (size_t)n + (size_t)ib] = acc;
      out->sigma[(size_t)ib * (size_t)n + (size_t)ia] = acc;
    }
  }

  /* Step 4: Monte Carlo marginal Top-K probabilities q_p = P(rank(p) <= K_eff). */
  const int32_t k_eff = min_i32(config->k_top, n);
  for (int32_t i = 0; i < n; ++i) out->q[i] = 0.0;
  if (n > 0 && k_eff == n) {
    /* When N <= K_top, every project is deterministically in the top K_eff. */
    for (int32_t i = 0; i < n; ++i) out->q[i] = 1.0;
  } else if (n > 0) {
    prng_state rng;
    prng_seed(&rng, seed);
    for (int32_t s = 0; s < config->mc_draws; ++s) {
      /* Draw z ~ N(0, I_{N+1}) and solve L_temp^T delta = z so delta ~ N(0, H_temp^{-1}). */
      for (int32_t i = 0; i < p; ++i) mem.mc_sample[i] = prng_standard_normal(&rng);
      backward_substitute(mem.chol_factor, p, mem.mc_sample);
      /* Maintain a descending insertion-sorted top-K_eff list of theta_hat + delta[0:N]. */
      int32_t cnt = 0;
      for (int32_t i = 0; i < n; ++i) {
        const double val = fit->theta[i] + mem.mc_sample[i];
        if (cnt == k_eff && !(val > mem.best_val[k_eff - 1])) continue;
        int32_t pos = (cnt < k_eff) ? cnt++ : k_eff - 1;
        while (pos > 0 && mem.best_val[pos - 1] < val) {
          mem.best_val[pos] = mem.best_val[pos - 1];
          mem.best_idx[pos] = mem.best_idx[pos - 1];
          --pos;
        }
        mem.best_val[pos] = val;
        mem.best_idx[pos] = i;
      }
      for (int32_t i = 0; i < k_eff; ++i) out->q[mem.best_idx[i]] += 1.0;
    }
    const double inv = 1.0 / (double)config->mc_draws;
    for (int32_t i = 0; i < n; ++i) out->q[i] *= inv;
  }

  /* Step 5: Sort projects by descending q_p (ties: theta_p desc, index asc) and grow shortlist
   * from shortlist_min up to shortlist_max while expected capture (sum q_p / K_eff) < threshold. */
  for (int32_t i = 0; i < n; ++i) out->order[i] = i;
  const shortlist_sort_ctx oc = {.q = out->q, .theta = fit->theta};
  merge_sort_indices(out->order, mem.sort_tmp, n, compare_shortlist_candidates, &oc);
  const int32_t smin = min_i32(config->shortlist_min, n);
  const int32_t smax = min_i32(config->shortlist_max, n);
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
  return STATUS_OK;
}
