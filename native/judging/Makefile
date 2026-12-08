# Freestanding C23 -> wasm32 build with OpenLibm.
#
# Targets:
#   make            Build build/dev/judging.wasm (dev build; builds OpenLibm first if needed)
#   make release    Build build/release/judging.wasm (optimized release build with LTO & stripped symbols)
#   make openlibm   Build $(OPENLIBM_DIR)/libopenlibm.a for wasm32
#   make test       Run the Bun numerical verification suite (pass BUILD_TYPE=release for release)
#   make clean      Remove build outputs and OpenLibm build artifacts
#
# Toolchain overrides: `make CC=clang-23 AR=llvm-ar-23`.

OPENLIBM_DIR ?= third_party/openlibm
BUN          ?= bun
BUILD_DIR    ?= build
BUILD_TYPE   ?= dev
OBJ_DIR      := $(BUILD_DIR)/$(BUILD_TYPE)
TARGET       := $(OBJ_DIR)/judging.wasm

# Prefer LLVM tools over GNU Make's built-in cc/ar defaults unless overridden.
ifeq ($(origin CC),default)
CC := clang
endif
ifeq ($(origin AR),default)
AR := llvm-ar
endif

OPENLIBM_LIB := $(OPENLIBM_DIR)/libopenlibm.a

SRCS := $(wildcard src/*.c)
OBJS := $(patsubst src/%.c,$(OBJ_DIR)/%.o,$(SRCS))
DEPS := $(OBJS:.o=.d)

WASM_FLAGS := --target=wasm32 -ffreestanding -nostdlib

ifeq ($(BUILD_TYPE),release)
OPT_CFLAGS  := -O3 -flto -DNDEBUG
OPT_LDFLAGS := -flto -Wl,--lto-O3 -Wl,--strip-all
else ifeq ($(BUILD_TYPE),dev)
OPT_CFLAGS  := -O2 -g
OPT_LDFLAGS :=
else
$(error Invalid BUILD_TYPE '$(BUILD_TYPE)'; expected 'dev' or 'release')
endif

# Silence clang's unused-argument warning for -nostdlib during -c compilation under -Werror.
CFLAGS := -std=c23 $(OPT_CFLAGS) $(WASM_FLAGS) -Wall -Wextra -Werror \
          -Wno-unused-command-line-argument \
          -fvisibility=hidden -ffunction-sections -fdata-sections \
          -Iinclude -isystem $(OPENLIBM_DIR)/include -MMD -MP

LDFLAGS := $(WASM_FLAGS) $(OPT_LDFLAGS) -Wl,--no-entry -Wl,--gc-sections \
           -Wl,-z,stack-size=262144 -Wl,--error-limit=0

.PHONY: all release openlibm clean test

all: $(TARGET)

release:
	$(MAKE) BUILD_TYPE=release all

openlibm: $(OPENLIBM_LIB)

$(OPENLIBM_LIB):
	@test -f $(OPENLIBM_DIR)/Makefile || { \
	  echo "OpenLibm not found in $(OPENLIBM_DIR); run: git submodule update --init" >&2; exit 1; }
	$(MAKE) -C$(OPENLIBM_DIR) ARCH=wasm32 CC="$(CC)" AR="$(AR)" libopenlibm.a

$(OBJ_DIR):
	mkdir -p $@

$(OBJ_DIR)/%.o: src/%.c | $(OBJ_DIR) $(OPENLIBM_LIB)
	$(CC) $(CFLAGS) -c $< -o $@

$(TARGET): $(OBJS) $(OPENLIBM_LIB)
	$(CC) $(LDFLAGS) -o $@ $(OBJS) $(OPENLIBM_LIB)

test: $(TARGET)
	$(BUN) test/verify.ts $(TARGET)

clean:
	rm -rf $(BUILD_DIR)
	-$(MAKE) -C$(OPENLIBM_DIR) clean ARCH=wasm32

-include $(DEPS)
