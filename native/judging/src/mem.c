/**
 * @file mem.c
 * @brief Freestanding implementations of memory intrinsics (`memcpy`, `memmove`,
 *        `memset`, `memcmp`) required by `-nostdlib` wasm32 compilation.
 */
#include <stddef.h>
#include <stdint.h>

/** Prevent LLVM from lowering these loops into recursive calls to themselves. */
#define FREESTANDING_MEM_FN __attribute__((no_builtin, used))

typedef uint64_t __attribute__((may_alias)) u64_may_alias;

/**
 * @brief Copy `n` non-overlapping bytes from `src` to `dst`.
 *
 * @param[out] dst Destination buffer.
 * @param src      Source buffer.
 * @param n        Number of bytes to copy.
 * @return `dst`.
 */
FREESTANDING_MEM_FN void *memcpy(void *restrict dst, const void *restrict src, size_t n) {
  unsigned char *d = (unsigned char *)dst;
  const unsigned char *s = (const unsigned char *)src;
  /* Fast path: copy 8 bytes at a time when both pointers are 8-byte aligned. */
  if ((((uintptr_t)d | (uintptr_t)s) & 7u) == 0) {
    for (; n >= 8; n -= 8, d += 8, s += 8)
      *(u64_may_alias *)(void *)d = *(const u64_may_alias *)(const void *)s;
  }
  while (n--) *d++ = *s++;
  return dst;
}

/**
 * @brief Copy `n` potentially overlapping bytes from `src` to `dst`.
 *
 * @param[out] dst Destination buffer.
 * @param src      Source buffer.
 * @param n        Number of bytes to copy.
 * @return `dst`.
 */
FREESTANDING_MEM_FN void *memmove(void *dst, const void *src, size_t n) {
  unsigned char *d = (unsigned char *)dst;
  const unsigned char *s = (const unsigned char *)src;
  if (d == s || n == 0) return dst;
  /* Copy forward when non-overlapping or dst < src; copy backward when dst overlaps the tail of src. */
  if ((uintptr_t)d < (uintptr_t)s || (uintptr_t)d - (uintptr_t)s >= n) {
    while (n--) *d++ = *s++;
  } else {
    d += n;
    s += n;
    while (n--) *--d = *--s;
  }
  return dst;
}

/**
 * @brief Fill `n` bytes of `dst` with `(unsigned char)value`.
 *
 * @param[out] dst Destination buffer.
 * @param value    Byte value to fill.
 * @param n        Number of bytes to write.
 * @return `dst`.
 */
FREESTANDING_MEM_FN void *memset(void *dst, int value, size_t n) {
  unsigned char *d = (unsigned char *)dst;
  unsigned char v = (unsigned char)value;
  /* Fast path: broadcast byte across a 64-bit word when dst is 8-byte aligned. */
  if (((uintptr_t)d & 7u) == 0) {
    uint64_t w = 0x0101010101010101ull * v;
    for (; n >= 8; n -= 8, d += 8) *(u64_may_alias *)(void *)d = w;
  }
  while (n--) *d++ = v;
  return dst;
}

/**
 * @brief Compare `n` bytes of two memory regions lexicographically.
 *
 * @param a First buffer.
 * @param b Second buffer.
 * @param n Number of bytes to compare.
 * @return -1 if `a < b`, 1 if `a > b`, or 0 if equal.
 */
FREESTANDING_MEM_FN int memcmp(const void *a, const void *b, size_t n) {
  const unsigned char *x = (const unsigned char *)a;
  const unsigned char *y = (const unsigned char *)b;
  for (; n; --n, ++x, ++y) {
    if (*x != *y) return *x < *y ? -1 : 1;
  }
  return 0;
}
