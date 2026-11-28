/*
 * linalg.c — dense row-major Cholesky and triangular solves.
 */
#include "internal.h"

bool jg_cholesky(double *a, int32_t n) {
  for (int32_t j = 0; j < n; ++j) {
    double *rj = a + (size_t)j * (size_t)n;
    double d = rj[j];
    for (int32_t k = 0; k < j; ++k) d -= rj[k] * rj[k];
    if (!(d > 0.0) || !jg_isfinite(d)) return false;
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
  for (int32_t i = 0; i < n; ++i) {
    double *ri = a + (size_t)i * (size_t)n;
    for (int32_t j = i + 1; j < n; ++j) ri[j] = 0.0;
  }
  return true;
}

void jg_forward_subst(const double *l, int32_t n, double *b) {
  for (int32_t i = 0; i < n; ++i) {
    const double *ri = l + (size_t)i * (size_t)n;
    double s = b[i];
    for (int32_t k = 0; k < i; ++k) s -= ri[k] * b[k];
    b[i] = s / ri[i];
  }
}

void jg_backward_subst(const double *l, int32_t n, double *y) {
  /* Column-oriented on L^T == row-oriented on L (contiguous access). */
  for (int32_t i = n - 1; i >= 0; --i) {
    const double *ri = l + (size_t)i * (size_t)n;
    const double xi = y[i] / ri[i];
    y[i] = xi;
    for (int32_t k = 0; k < i; ++k) y[k] -= ri[k] * xi;
  }
}

void jg_lower_inverse(const double *l, int32_t n, double *linv) {
  const size_t nn = (size_t)n;
  for (size_t i = 0; i < nn * nn; ++i) linv[i] = 0.0;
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
