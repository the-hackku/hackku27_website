/**
 * @file abi.c
 * @brief ABI introspection helpers exported to the WebAssembly host.
 */
#include "internal.h"

/** Linker-provided start of free linear memory after static data and stack. */
extern unsigned char __heap_base;

/**
 * @brief Return the compiled ABI version number (::ABI_VERSION).
 *
 * @return Integer ABI version.
 */
int32_t abi_version(void) { return ABI_VERSION; }

/**
 * @brief Return `sizeof()` for the ABI struct identified by `id`.
 *
 * @param id Member of ::abi_struct_id.
 * @return Struct size in bytes, or 0 for an unknown identifier.
 */
uint32_t struct_size(int32_t id) {
  switch (id) {
    case ABI_STRUCT_TRACK_DATA: return (uint32_t)sizeof(track_data);
    case ABI_STRUCT_TRACK_CONFIG: return (uint32_t)sizeof(track_config);
    case ABI_STRUCT_TRACK_FIT_RESULT: return (uint32_t)sizeof(track_fit_result);
    case ABI_STRUCT_UNCERTAINTY_CONFIG: return (uint32_t)sizeof(uncertainty_config);
    case ABI_STRUCT_UNCERTAINTY_RESULT: return (uint32_t)sizeof(uncertainty_result);
    case ABI_STRUCT_BLUP_CONFIG: return (uint32_t)sizeof(blup_config);
    case ABI_STRUCT_BLUP_DATA: return (uint32_t)sizeof(blup_data);
    case ABI_STRUCT_BLUP_RESULT: return (uint32_t)sizeof(blup_result);
    default: return 0;
  }
}

/**
 * @brief Return the 8-byte aligned start address of free linear memory.
 *
 * @return First usable heap byte address.
 */
uintptr_t heap_base(void) {
  return ((uintptr_t)&__heap_base + 7u) & ~(uintptr_t)7u;
}

/**
 * @brief Return a static NUL-terminated ASCII description of a status code.
 *
 * @param status Member of ::status_code.
 * @return Static human-readable status message.
 */
const char *status_string(int32_t status) {
  switch (status) {
    case STATUS_OK: return "ok";
    case STATUS_ERR_INVALID_ARG: return "invalid argument";
    case STATUS_ERR_INVALID_CONFIG: return "invalid configuration";
    case STATUS_ERR_SCRATCH_TOO_SMALL: return "scratch buffer too small";
    case STATUS_ERR_SCRATCH_MISALIGNED: return "scratch buffer not 8-byte aligned";
    case STATUS_ERR_CHOLESKY_FAILED: return "cholesky factorization failed";
    case STATUS_ERR_NUMERICAL: return "non-finite value encountered";
    case STATUS_ERR_SIZE_OVERFLOW: return "dimensions overflow the address space";
    default: return "unknown status";
  }
}
