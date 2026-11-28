/**
 * @file linalg.c
 * @brief Dense row-major Cholesky decomposition, triangular solves, and
 *        lower-triangular matrix inversion.
 */
#include "internal.h"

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
bool cholesky_decompose(double *a, int32_t n) {
  /* Column-by-column factorization A = L L^T:
   *   L_{jj} = sqrt(A_{jj} - sum_{k < j} L_{jk}^2)
   *   L_{ij} = (A_{ij} - sum_{k < j} L_{ik} L_{jk}) / L_{jj}  for i > j. */
  for (int32_t j = 0; j < n; ++j) {
    double *rj = a + (size_t)j * (size_t)n;
    double d = rj[j];
    for (int32_t k = 0; k < j; ++k) d -= rj[k] * rj[k];
    if (!(d > 0.0) || !is_finite_f64(d)) return false;
    d = sqrt(d);
    rj[j] = d;
    const double inv = 1.0 / d;
    for (int32_t i = j + 1; i < n; ++i) {
      double *ri = a + (size_t)i * (size_t)n;
      double s = ri[j];
      for (int32_t k = 0; k < j; ++k) s -= ri[k] * rj[k];
      ri[j] = s * inv;
    }
  }
  /* Zero the strict upper triangle so callers can read L as a full dense matrix. */
  for (int32_t i = 0; i < n; ++i) {
    double *ri = a + (size_t)i * (size_t)n;
    for (int32_t j = i + 1; j < n; ++j) ri[j] = 0.0;
  }
  return true;
}

/**
 * @brief Solve lower-triangular system `L y = b` in place (`b <- y`).
 *
 * @param l         Lower-triangular row-major `n x n` matrix `L`.
 * @param n         System dimension.
 * @param[in,out] b Right-hand side vector, overwritten with solution `y`.
 */
void forward_substitute(const double *l, int32_t n, double *b) {
  /* Row-by-row solve: y_i = (b_i - sum_{k < i} L_{ik} y_k) / L_{ii}. */
  for (int32_t i = 0; i < n; ++i) {
    const double *ri = l + (size_t)i * (size_t)n;
    double s = b[i];
    for (int32_t k = 0; k < i; ++k) s -= ri[k] * b[k];
    b[i] = s / ri[i];
  }
}

/**
 * @brief Solve upper-triangular transpose system `L^T x = y` in place (`y <- x`).
 *
 * Traverses `L` row-by-row from bottom to top for contiguous memory access.
 *
 * @param l         Lower-triangular row-major `n x n` matrix `L`.
 * @param n         System dimension.
 * @param[in,out] y Right-hand side vector, overwritten with solution `x`.
 */
void backward_substitute(const double *l, int32_t n, double *y) {
  /* Column-oriented on L^T (row-oriented on L): solve x_i = y_i / L_{ii}, then
   * subtract L_{ik} * x_i from earlier entries y_k (k < i). */
  for (int32_t i = n - 1; i >= 0; --i) {
    const double *ri = l + (size_t)i * (size_t)n;
    const double xi = y[i] / ri[i];
    y[i] = xi;
    for (int32_t k = 0; k < i; ++k) y[k] -= ri[k] * xi;
  }
}

/**
 * @brief Invert a lower-triangular row-major `n x n` matrix `L` into `linv`.
 *
 * @param l         Lower-triangular `n x n` matrix `L`.
 * @param n         Matrix dimension.
 * @param[out] linv Destination `n x n` matrix receiving `L^{-1}` (upper triangle zeroed).
 */
void invert_lower_triangular(const double *l, int32_t n, double *linv) {
  const size_t nn = (size_t)n;
  for (size_t i = 0; i < nn * nn; ++i) linv[i] = 0.0;
  /* Solve L * col_c(L^{-1}) = e_c for each column c: diagonal 1 / L_{cc}, then
   * subdiagonal L^{-1}_{ic} = -(sum_{k=c}^{i-1} L_{ik} L^{-1}_{kc}) / L_{ii}. */
  for (int32_t c = 0; c < n; ++c) {
    linv[(size_t)c * nn + (size_t)c] = 1.0 / l[(size_t)c * nn + (size_t)c];
    for (int32_t i = c + 1; i < n; ++i) {
      const double *ri = l + (size_t)i * nn;
      double s = 0.0;
      for (int32_t k = c; k < i; ++k) s += ri[k] * linv[(size_t)k * nn + (size_t)c];
      linv[(size_t)i * nn + (size_t)c] = -s / ri[i];
    }
  }
}
