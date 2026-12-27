# QPDF -> WebAssembly (ES6 Worker module) build using Emscripten ports (zlib + libjpeg).
#
# Targets:
#   make            Build build/dev/qpdf.{mjs,wasm} (dev build; builds Emscripten ports if needed)
#   make release    Build build/release/qpdf.{mjs,wasm} (size-optimized release build with LTO)
#   make ports      Pre-build Emscripten's zlib and libjpeg ports into the sysroot cache
#   make test       Run the Bun verification suite (pass BUILD_TYPE=release for release)
#   make clean      Remove build outputs
#
# Toolchain overrides: `make EMCC=/path/to/emcc` or ensure emsdk / /usr/lib/emscripten is on PATH.

QPDF_DIR    ?= third_party/qpdf
BUN         ?= bun
BUILD_DIR   ?= build
BUILD_TYPE  ?= dev
OBJ_DIR     := $(BUILD_DIR)/$(BUILD_TYPE)
CMAKE_DIR   := $(OBJ_DIR)/cmake
TARGET_JS   := $(OBJ_DIR)/qpdf.mjs
TARGET_WASM := $(OBJ_DIR)/qpdf.wasm

# Auto-detect Arch Linux /usr/lib/emscripten if emcc is not already on PATH
export PATH := $(PATH):/usr/lib/emscripten

EMCXX     ?= em++
EMCMAKE   ?= emcmake
EMBUILDER ?= embuilder
CMAKE     ?= cmake
NPROC     := $(shell nproc 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo 4)

ifeq ($(BUILD_TYPE),release)
OPT_FLAGS := -Oz -flto -DNDEBUG
else ifeq ($(BUILD_TYPE),dev)
OPT_FLAGS := -O2 -g
else
$(error Invalid BUILD_TYPE '$(BUILD_TYPE)'; expected 'dev' or 'release')
endif

PORT_FLAGS := -sUSE_ZLIB=1 -sUSE_LIBJPEG=1
COMMON_FLAGS := $(OPT_FLAGS) $(PORT_FLAGS)

# Worker-only native ES6 module: zero Node fs/path glue, clean dynamic import() from Web Worker
EMCC_LDFLAGS := \
	$(OPT_FLAGS) \
	$(PORT_FLAGS) \
	-fexceptions \
	-sEXPORT_ES6=1 \
	-sMODULARIZE=1 \
	-sENVIRONMENT=worker \
	-sINVOKE_RUN=0 \
	-sALLOW_MEMORY_GROWTH=1 \
	-sNO_DISABLE_EXCEPTION_CATCHING=1 \
	-sEXPORTED_RUNTIME_METHODS='["callMain","FS"]'

LIBQPDF_A := $(CMAKE_DIR)/libqpdf/libqpdf.a

.PHONY: all release ports check-tools clean test

all: $(TARGET_JS)

release:
	$(MAKE) BUILD_TYPE=release all

check-tools:
	@command -v $(EMCXX) >/dev/null 2>&1 || { \
	  echo "Emscripten ($(EMCXX)) not found. Source emsdk_env.sh or install emscripten." >&2; exit 1; }
	@test -f $(QPDF_DIR)/CMakeLists.txt || { \
	  echo "QPDF not found in $(QPDF_DIR); run: git submodule update --init" >&2; exit 1; }

ports: check-tools
	$(EMBUILDER) build zlib libjpeg

$(CMAKE_DIR)/CMakeCache.txt: | check-tools ports
	mkdir -p $(CMAKE_DIR)
	$(EMCMAKE) $(CMAKE) -S $(QPDF_DIR) -B $(CMAKE_DIR) \
		-DCMAKE_BUILD_TYPE=Release \
		-DBUILD_SHARED_LIBS=OFF \
		-DBUILD_STATIC_LIBS=ON \
		-DBUILD_DOC=OFF \
		-DINSTALL_MANUAL=OFF \
		-DUSE_IMPLICIT_CRYPTO=OFF \
		-DREQUIRE_CRYPTO_NATIVE=ON \
		-DREQUIRE_CRYPTO_OPENSSL=OFF \
		-DREQUIRE_CRYPTO_GNUTLS=OFF \
		-DCMAKE_C_FLAGS="$(COMMON_FLAGS)" \
		-DCMAKE_CXX_FLAGS="$(COMMON_FLAGS) -fexceptions"

$(LIBQPDF_A): $(CMAKE_DIR)/CMakeCache.txt
	$(CMAKE) --build $(CMAKE_DIR) --target libqpdf -j$(NPROC)

$(TARGET_JS): $(LIBQPDF_A)
	$(EMCXX) $(EMCC_LDFLAGS) \
		-I$(QPDF_DIR)/include \
		-I$(CMAKE_DIR)/include \
		$(QPDF_DIR)/qpdf/qpdf.cc \
		$(LIBQPDF_A) \
		-o $(TARGET_JS)

test: $(TARGET_JS)
	$(BUN) test/verify.ts $(TARGET_JS) $(TARGET_WASM)

clean:
	rm -rf $(BUILD_DIR)
