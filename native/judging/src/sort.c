/**
 * @file sort.c
 * @brief Stable bottom-up merge sort for `int32_t` index arrays.
 */
#include "internal.h"

/**
 * @brief Stable bottom-up merge sort over an array of `int32_t` indices.
 *
 * @param[in,out] idx Index array of length `n` to sort in place.
 * @param tmp         Temporary scratch array of length `n`.
 * @param n           Number of indices.
 * @param cmp         Ordering comparator.
 * @param ctx         Opaque context passed to `cmp`.
 */
void merge_sort_indices(int32_t *idx, int32_t *tmp, int32_t n, index_compare_fn cmp,
                        const void *ctx) {
  if (n < 2) return;
  int32_t *src = idx;
  int32_t *dst = tmp;
  /* Double run width each pass (clamped at n to avoid int32 overflow) and ping-pong src/dst. */
  for (int32_t width = 1; width < n; width = (width > n / 2) ? n : width * 2) {
    for (int32_t lo = 0; lo < n;) {
      const int32_t mid = (n - lo > width) ? lo + width : n;
      const int32_t hi = (n - mid > width) ? mid + width : n;
      int32_t i = lo, j = mid, o = lo;
      /* Take from the right run only when strictly less, preserving stability on ties. */
      while (i < mid && j < hi) dst[o++] = (cmp(src[j], src[i], ctx) < 0) ? src[j++] : src[i++];
      while (i < mid) dst[o++] = src[i++];
      while (j < hi) dst[o++] = src[j++];
      lo = hi;
    }
    int32_t *t = src;
    src = dst;
    dst = t;
  }
  /* Copy back into idx when an odd number of passes leaves the sorted result in tmp. */
  if (src != idx) {
    for (int32_t i = 0; i < n; ++i) idx[i] = src[i];
  }
}
