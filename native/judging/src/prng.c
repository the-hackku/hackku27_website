/**
 * @file prng.c
 * @brief Deterministic xoshiro256** PRNG seeded via splitmix64, with Box-Muller
 *        standard normal sampling.
 */
#include "internal.h"

/**
 * @brief Rotate a 64-bit unsigned integer left by `k` bits.
 *
 * @param x Value to rotate.
 * @param k Bit rotation count in `[1, 63]`.
 * @return Rotated value.
 */
static inline uint64_t rotl64(uint64_t x, int k) { return (x << k) | (x >> (64 - k)); }

/**
 * @brief Advance a splitmix64 state and return the next 64-bit word.
 *
 * @param[in,out] x Running splitmix64 state.
 * @return Mixed 64-bit value.
 */
static uint64_t splitmix64(uint64_t *x) {
  uint64_t z = (*x += 0x9E3779B97F4A7C15ull);
  z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ull;
  z = (z ^ (z >> 27)) * 0x94D049BB133111EBull;
  return z ^ (z >> 31);
}

/**
 * @brief Seed a xoshiro256** PRNG state via splitmix64.
 *
 * @param[out] rng PRNG state to initialize.
 * @param seed     64-bit seed value.
 */
void prng_seed(prng_state *rng, uint64_t seed) {
  /* Expand a single 64-bit seed into 256 bits of state via splitmix64. */
  uint64_t x = seed;
  for (int i = 0; i < 4; ++i) rng->s[i] = splitmix64(&x);
  /* Guard against the absorbing all-zero state of xoshiro256**. */
  if ((rng->s[0] | rng->s[1] | rng->s[2] | rng->s[3]) == 0) rng->s[0] = 1;
  rng->has_spare = false;
  rng->spare = 0.0;
}

/**
 * @brief Advance xoshiro256** and return the next 64-bit unsigned integer.
 *
 * @param[in,out] rng PRNG state.
 * @return Next 64-bit pseudorandom integer.
 */
uint64_t prng_next_u64(prng_state *rng) {
  uint64_t *s = rng->s;
  /* Star-star output scrambler followed by the linear xoshiro256 state transition. */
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

/**
 * @brief Draw a uniform double in the open interval `(0, 1)`.
 *
 * Uses 53 random bits offset by half an ULP so endpoints 0 and 1 are excluded.
 *
 * @param[in,out] rng PRNG state.
 * @return Uniform sample in `(0, 1)`.
 */
double prng_uniform_open(prng_state *rng) {
  return ((double)(prng_next_u64(rng) >> 11) + 0.5) * 0x1.0p-53;
}

/**
 * @brief Draw a standard normal N(0, 1) variate using Box-Muller.
 *
 * @param[in,out] rng PRNG state.
 * @return Standard normal sample.
 */
double prng_standard_normal(prng_state *rng) {
  if (rng->has_spare) {
    rng->has_spare = false;
    return rng->spare;
  }
  /* Box-Muller transform: convert two uniform (0, 1) draws into a pair of N(0, 1) variates. */
  const double u1 = prng_uniform_open(rng);
  const double u2 = prng_uniform_open(rng);
  const double r = sqrt(-2.0 * log(u1));
  const double a = 2.0 * MATH_PI * u2;
  rng->spare = r * sin(a);
  rng->has_spare = true;
  return r * cos(a);
}
