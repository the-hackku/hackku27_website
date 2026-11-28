/*
 * sort.c — stable bottom-up merge sort over int32 index arrays.
 */
#include "internal.h"

void jg_sort_indices(int32_t *idx, int32_t *tmp, int32_t n, jg_cmp_fn cmp, const void *ctx) {
  if (n < 2) return;
  int32_t *src = idx;
  int32_t *dst = tmp;
  for (int32_t width = 1; width < n; width = (width > n / 2) ? n : width * 2) {
    for (int32_t lo = 0; lo < n;) {
      const int32_t mid = (n - lo > width) ? lo + width : n;
      const int32_t hi = (n - mid > width) ? mid + width : n;
      int32_t i = lo, j = mid, o = lo;
      while (i < mid && j < hi) dst[o++] = (cmp(src[j], src[i], ctx) < 0) ? src[j++] : src[i++];
      while (i < mid) dst[o++] = src[i++];
      while (j < hi) dst[o++] = src[j++];
      lo = hi;
    }
    int32_t *t = src;
    src = dst;
    dst = t;
  }
  if (src != idx) {
    for (int32_t i = 0; i < n; ++i) idx[i] = src[i];
  }
}
