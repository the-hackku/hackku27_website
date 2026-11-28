# HackKU judging core: freestanding C23 -> wasm32 (+ OpenLibm).
#
#   make            build build/judging.wasm (builds OpenLibm first)
#   make openlibm   build only $(OPENLIBM_DIR)/libopenlibm.a for wasm32
#   make test       run the Bun verification harness against the module
#   make clean      remove build outputs (and OpenLibm objects)
#
# Override tools if needed, e.g. `make CC=clang-23 AR=llvm-ar-23`.

OPENLIBM_DIR ?= third_party/openlibm
BUN          ?= bun
BUILD_DIR    ?= build
TARGET       := $(BUILD_DIR)/judging.wasm

# GNU make predefines CC=cc and AR=ar; prefer the LLVM tools unless overridden.
ifeq ($(origin CC),default)
CC := clang
endif
ifeq ($(origin AR),default)
AR := llvm-ar
endif

OPENLIBM_LIB := $(OPENLIBM_DIR)/libopenlibm.a

SRCS := $(wildcard src/*.c)
OBJS := $(patsubst src/%.c,$(BUILD_DIR)/%.o,$(SRCS))
DEPS := $(OBJS:.o=.d)

WASM_FLAGS := --target=wasm32 -ffreestanding -nostdlib

# -nostdlib only affects linking; silence clang's "unused argument" note so
# -Werror can stay on while still passing it on every compile line.
CFLAGS := -std=c23 -O3 $(WASM_FLAGS) -Wall -Wextra -Werror \
          -Wno-unused-command-line-argument \
          -fvisibility=hidden -ffunction-sections -fdata-sections \
          -Iinclude -isystem $(OPENLIBM_DIR)/include -MMD -MP

LDFLAGS := $(WASM_FLAGS) -Wl,--no-entry -Wl,--gc-sections -Wl,--strip-debug \
           -Wl,-z,stack-size=262144 -Wl,--error-limit=0

.PHONY: all openlibm clean test

all: $(TARGET)

openlibm: $(OPENLIBM_LIB)

$(OPENLIBM_LIB):
	@test -f $(OPENLIBM_DIR)/Makefile || { \
	  echo "OpenLibm not found in $(OPENLIBM_DIR); run: git submodule update --init" >&2; exit 1; }
	$(MAKE) -C$(OPENLIBM_DIR) ARCH=wasm32 CC="$(CC)" AR="$(AR)" libopenlibm.a

$(BUILD_DIR):
	mkdir -p $@

$(BUILD_DIR)/%.o: src/%.c | $(BUILD_DIR) $(OPENLIBM_LIB)
	$(CC) $(CFLAGS) -c $< -o $@

$(TARGET): $(OBJS) $(OPENLIBM_LIB)
	$(CC) $(LDFLAGS) -o $@ $(OBJS) $(OPENLIBM_LIB)

test: $(TARGET)
	$(BUN) test/verify.ts $(TARGET)

clean:
	rm -rf $(BUILD_DIR)
	-$(MAKE) -C$(OPENLIBM_DIR) clean ARCH=wasm32

-include $(DEPS)
