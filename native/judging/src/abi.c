/*
 * abi.c — ABI introspection helpers exported to the host.
 */
#include "internal.h"

/* ---------------------------------------------------------------------------
 * Introspection
 * ------------------------------------------------------------------------- */
extern unsigned char __heap_base; /* provided by wasm-ld */

int32_t judging_abi_version(void) { return JUDGING_ABI_VERSION; }

uint32_t judging_struct_size(int32_t id) {
  switch (id) {
    case JUDGING_STRUCT_TRACK_DATA: return (uint32_t)sizeof(judging_track_data);
    case JUDGING_STRUCT_TRACK_CONFIG: return (uint32_t)sizeof(judging_track_config);
    case JUDGING_STRUCT_TRACK_FIT_RESULT: return (uint32_t)sizeof(judging_track_fit_result);
    case JUDGING_STRUCT_UNCERTAINTY_CONFIG: return (uint32_t)sizeof(judging_uncertainty_config);
    case JUDGING_STRUCT_UNCERTAINTY_RESULT: return (uint32_t)sizeof(judging_uncertainty_result);
    case JUDGING_STRUCT_BLUP_CONFIG: return (uint32_t)sizeof(judging_blup_config);
    case JUDGING_STRUCT_BLUP_DATA: return (uint32_t)sizeof(judging_blup_data);
    case JUDGING_STRUCT_BLUP_RESULT: return (uint32_t)sizeof(judging_blup_result);
    default: return 0;
  }
}

uintptr_t judging_heap_base(void) {
  return ((uintptr_t)&__heap_base + 7u) & ~(uintptr_t)7u;
}

const char *judging_status_string(int32_t status) {
  switch (status) {
    case JUDGING_OK: return "ok";
    case JUDGING_ERR_INVALID_ARG: return "invalid argument";
    case JUDGING_ERR_INVALID_CONFIG: return "invalid configuration";
    case JUDGING_ERR_SCRATCH_TOO_SMALL: return "scratch buffer too small";
    case JUDGING_ERR_SCRATCH_MISALIGNED: return "scratch buffer not 8-byte aligned";
    case JUDGING_ERR_CHOLESKY_FAILED: return "cholesky factorization failed";
    case JUDGING_ERR_NUMERICAL: return "non-finite value encountered";
    case JUDGING_ERR_SIZE_OVERFLOW: return "dimensions overflow the address space";
    default: return "unknown status";
  }
}
