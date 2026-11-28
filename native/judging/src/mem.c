/*
 * mem.c — freestanding implementations of the memory intrinsics that Clang/LLVM
 * may emit calls to (struct copies, zero-initialisation, loop idioms). Without
 * them the -nostdlib module would import these symbols from the host.
 *
 * `no_builtin` stops the optimizer from recognising these loops as the very
 * functions being defined (which would recurse infinitely).
 */
#include <stddef.h>
#include <stdint.h>

#define JG_MEMFN __attribute__((no_builtin, used))

typedef uint64_t __attribute__((may_alias)) jg_u64_alias;

JG_MEMFN void *memcpy(void *restrict dst, const void *restrict src, size_t n) {
  unsigned char *d = (unsigned char *)dst;
  const unsigned char *s = (const unsigned char *)src;
  if ((((uintptr_t)d | (uintptr_t)s) & 7u) == 0) {
    for (; n >= 8; n -= 8, d += 8, s += 8)
      *(jg_u64_alias *)(void *)d = *(const jg_u64_alias *)(const void *)s;
  }
  while (n--) *d++ = *s++;
  return dst;
}

JG_MEMFN void *memmove(void *dst, const void *src, size_t n) {
  unsigned char *d = (unsigned char *)dst;
  const unsigned char *s = (const unsigned char *)src;
  if (d == s || n == 0) return dst;
  if ((uintptr_t)d < (uintptr_t)s || (uintptr_t)d - (uintptr_t)s >= n) {
    while (n--) *d++ = *s++;
  } else {
    d += n;
    s += n;
    while (n--) *--d = *--s;
  }
  return dst;
}

JG_MEMFN void *memset(void *dst, int value, size_t n) {
  unsigned char *d = (unsigned char *)dst;
  unsigned char v = (unsigned char)value;
  if (((uintptr_t)d & 7u) == 0) {
    uint64_t w = 0x0101010101010101ull * v;
    for (; n >= 8; n -= 8, d += 8) *(jg_u64_alias *)(void *)d = w;
  }
  while (n--) *d++ = v;
  return dst;
}

JG_MEMFN int memcmp(const void *a, const void *b, size_t n) {
  const unsigned char *x = (const unsigned char *)a;
  const unsigned char *y = (const unsigned char *)b;
  for (; n; --n, ++x, ++y) {
    if (*x != *y) return *x < *y ? -1 : 1;
  }
  return 0;
}
