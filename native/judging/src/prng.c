/*
 * prng.c — deterministic xoshiro256** generator seeded through splitmix64,
 * with a Box-Muller transform for standard normal draws. All state lives in
 * the caller-owned jg_rng (no globals).
 */
#include "internal.h"

static inline uint64_t rotl64(uint64_t x, int k) { return (x << k) | (x >> (64 - k)); }

static uint64_t splitmix64(uint64_t *x) {
  uint64_t z = (*x += 0x9E3779B97F4A7C15ull);
  z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ull;
  z = (z ^ (z >> 27)) * 0x94D049BB133111EBull;
  return z ^ (z >> 31);
}

void jg_rng_seed(jg_rng *rng, uint64_t seed) {
  uint64_t x = seed;
  for (int i = 0; i < 4; ++i) rng->s[i] = splitmix64(&x);
  /* splitmix64 output is a bijection of distinct states, so an all-zero
   * xoshiro state is impossible; guard anyway. */
  if ((rng->s[0] | rng->s[1] | rng->s[2] | rng->s[3]) == 0) rng->s[0] = 1;
  rng->has_spare = false;
  rng->spare = 0.0;
}

uint64_t jg_rng_next(jg_rng *rng) {
  uint64_t *s = rng->s;
  const uint64_t result = rotl64(s[1] * 5u, 7) * 9u;
  const uint64_t t = s[1] << 17;
  s[2] ^= s[0];
  s[3] ^= s[1];
  s[1] ^= s[2];
  s[0] ^= s[3];
  s[2] ^= t;
  s[3] = rotl64(s[3], 45);
  return result;
}

double jg_rng_uniform(jg_rng *rng) {
  /* 53 random bits, offset by half an ulp: values in (0, 1), never 0 or 1. */
  return ((double)(jg_rng_next(rng) >> 11) + 0.5) * 0x1.0p-53;
}

double jg_rng_normal(jg_rng *rng) {
  if (rng->has_spare) {
    rng->has_spare = false;
    return rng->spare;
  }
  const double u1 = jg_rng_uniform(rng);
  const double u2 = jg_rng_uniform(rng);
  const double r = sqrt(-2.0 * log(u1));
  const double a = 2.0 * JG_PI * u2;
  rng->spare = r * sin(a);
  rng->has_spare = true;
  return r * cos(a);
}
