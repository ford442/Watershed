cmake_minimum_required(VERSION 3.20)
project(WatershedNative CXX)

# C++20 (#467): std::span / std::bit_cast / [[likely]]. The pinned emcc's clang
# and the host toolchains in CI both support it.
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

# Compute TUs compile on host and WASM. bindings.cpp is WASM-only: the plain
# C ABI (extern "C" ws_* exports). Keep this list in sync with WASM.md.
set(COMPUTE_SOURCES
    forces.cpp
    swe.cpp
    chores.cpp
    particles.cpp
    routing.cpp
)

add_library(watershed_compute STATIC ${COMPUTE_SOURCES})
target_include_directories(watershed_compute PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}")

# The river voice: a second wasm module (watershed_voice.wasm), standalone (no
# glue, no imports), instantiated inside an AudioWorkletGlobalScope. Its own
# ABI (voice_abi.def → voice_abi_generated.h, voiceAbi.generated.ts); it shares
# common.h and simdf32.h with the compute TUs but links none of them, so the
# worklet carries ~16 kB instead of the solver. Host builds link the same core
# into the host smoke and the voice fuzzer.
add_library(watershed_voice_core STATIC river_voice.cpp)
target_include_directories(watershed_voice_core PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}")

# One ABI source (#575): abi.def declares every export; scripts/gen-abi.mjs
# generates abi_generated.h (these wrappers and constants), the TS table and
# the WASM.md reference from it. --check runs before anything compiles, on
# every build of either branch, and fails when a generated file drifted or an
# implementation header's prototype disagrees with abi.def (types, names,
# order): a parameter swap anywhere is a red native build. Node is on every
# machine that builds this (pnpm); without it the check is skipped loudly.
find_program(WATERSHED_NODE node)
if(WATERSHED_NODE)
    add_custom_target(abi_check ALL
        COMMAND "${WATERSHED_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/../scripts/gen-abi.mjs" --check
        WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/.."
        COMMENT "gen-abi --check: abi.def vs headers and generated files"
        VERBATIM
    )
    add_dependencies(watershed_compute abi_check)
    add_dependencies(watershed_voice_core abi_check)
else()
    message(WARNING "node not found: skipping gen-abi --check (abi.def vs the headers). Install Node to build with the ABI check.")
endif()

# One warning set for both branches (#559 B): the wasm32 build is the one that
# ships, and it is where size_t is 32-bit (the #520 overflow class), so it is
# held to at least the host's bar. -Wdouble-promotion / -Wimplicit-float-
# conversion guard the "one set of numbers" contract (native_digest.h): an
# accidental float -> double -> float round trip in a kernel changes bits
# without a sound. -Werror on both: a new warning is a red build, not noise.
set(WATERSHED_WARNINGS
    -Wall
    -Wextra
    -Wpedantic
    -Wshadow
    -Wdouble-promotion
    -Wimplicit-float-conversion
    -Wimplicit-int-conversion
    -Wsign-conversion
    -Wshorten-64-to-32
    -Wcast-align
    -Wnull-dereference
    -Werror
)
# The host smoke in CI also builds with the runner's GCC, which has no
# -Wimplicit-*-conversion / -Wshorten-64-to-32: its -Wconversion is the
# union of the three (and -Wsign-conversion stays explicit). emcc is clang.
if(NOT CMAKE_CXX_COMPILER_ID MATCHES "Clang")
    list(REMOVE_ITEM WATERSHED_WARNINGS -Wimplicit-float-conversion -Wimplicit-int-conversion -Wshorten-64-to-32)
    list(APPEND WATERSHED_WARNINGS -Wconversion)
endif()
target_compile_options(watershed_compute PRIVATE ${WATERSHED_WARNINGS})
target_compile_options(watershed_voice_core PRIVATE ${WATERSHED_WARNINGS})

if(EMSCRIPTEN)
    add_executable(watershed_native bindings.cpp)
    target_link_libraries(watershed_native PRIVATE watershed_compute)
    target_compile_options(watershed_native PRIVATE ${WATERSHED_WARNINGS})

    set_target_properties(watershed_native PROPERTIES
        SUFFIX ".js"
    )

    if(NOT CMAKE_BUILD_TYPE)
        set(CMAKE_BUILD_TYPE Release)
    endif()

    # Stack (#502): emcc 3.1.56 defaulted to a 64 KiB stack. Release names it so
    # the budget is visible here; Debug gets 256 KiB (-O0 frames are several
    # times larger) and STACK_OVERFLOW_CHECK=2, which checks the stack pointer
    # on every function entry, so an overflow is a named abort instead of the
    # stack silently running into the heap's static data.
    if(CMAKE_BUILD_TYPE STREQUAL "Debug")
        set(EM_OPT_FLAGS "-O0 -g3 -s ASSERTIONS=2 -s SAFE_HEAP=1 -s STACK_SIZE=256KB -s STACK_OVERFLOW_CHECK=2")
    else()
        set(EM_OPT_FLAGS "-O3 -s ASSERTIONS=0 -s STACK_SIZE=64KB")
    endif()

    # The one production path never requires SharedArrayBuffer: there is no
    # threads variant (retired in #533 — no consumer, production sends no
    # COOP/COEP; the sim worker, #455, is the off-main-thread path).
    # ENVIRONMENT is 'web,worker' on BOTH build types (#454): the Rapier worker
    # loads this same glue (src/physics/workerWasm.ts), and so does the sim
    # worker (#455). A 'web'-only glue hard-codes ENVIRONMENT_IS_WORKER=false and only
    # happened to work because EXPORT_ES6 resolves the .wasm via import.meta.url.
    # Debug adds 'node' (#502): the Debug binary is never shipped, and with it
    # the ws_trapTest path is tested under vitest against a binary that really
    # traps (wasmTrap.integration.test.ts). ASSERTIONS=2 otherwise aborts on node.
    if(CMAKE_BUILD_TYPE STREQUAL "Debug")
        set(EM_ENVIRONMENT "web,worker,node")
    else()
        set(EM_ENVIRONMENT "web,worker")
    endif()

    if(CMAKE_BUILD_TYPE STREQUAL "Debug")
        # -msimd128: the SWE stepper (lift, CFL max, 4-wide HLL + hydrostatic
        # reconstruction, gather — #467), particle Euler, chores autovec.
        set(EM_COMPILE_FLAGS
            -O0
            -g3
            # SIMD: the SWE stepper (incl. the HLL faces), Euler in
            # particles.cpp, optional chores.
            -msimd128
            -mbulk-memory
        )
        # -fno-exceptions / -fno-rtti at compile too (#502), as in Release: the
        # Debug binary is the one that reproduces a field trap, so it should
        # be the same language as the shipped one. WATERSHED_TRAP_TEST adds
        # ws_trapTest (bindings.cpp), which ?wasmTrapTest=1 calls (wasmTrap.ts).
        target_compile_options(watershed_compute PRIVATE ${EM_COMPILE_FLAGS} -fno-exceptions -fno-rtti)
        target_compile_options(watershed_native PRIVATE ${EM_COMPILE_FLAGS} -fno-exceptions -fno-rtti)
        target_compile_definitions(watershed_native PRIVATE WATERSHED_TRAP_TEST=1)
        # libc++ hardening: every std::span / std::vector index and every
        # subspan is bounds-checked in the wasm32 build, the one the host
        # _GLIBCXX_ASSERTIONS builds stand in for. emcc 4.x ships a libc++ past
        # 18, where the old _LIBCPP_ENABLE_DEBUG_MODE (libc++ 17, emcc 3.1.56)
        # is gone and the all-checks-but-ABI-changing mode is EXTENSIVE (#554 C).
        # A failed check is a named abort.
        target_compile_definitions(watershed_compute PRIVATE _LIBCPP_HARDENING_MODE=_LIBCPP_HARDENING_MODE_EXTENSIVE)
        target_compile_definitions(watershed_native PRIVATE _LIBCPP_HARDENING_MODE=_LIBCPP_HARDENING_MODE_EXTENSIVE)
        set(EM_VOICE_COMPILE_FLAGS ${EM_COMPILE_FLAGS} -fno-exceptions -fno-rtti)
    else()
        # Every TU, bindings.cpp included, is -fno-rtti / -fno-exceptions:
        # the C ABI (#467) has no Embind typeid to match, so nothing needs RTTI.
        # FP model: IEEE, the same as the host build below. No -ffast-math —
        # reassociation and approximate functions made the shipped binary
        # compute different SWE and routing bits from the host goldens, and
        # replays / ghosts need one set of numbers. emscripten/native_digest.h
        # pins host == wasm bit for bit (host_smoke.cpp, and
        # nativeDigest.integration.test.ts on the shipped pair); a flag that
        # breaks it is the wrong flag, not a tolerance to loosen. The hot SWE
        # kernels are hand-vectorised in simdf32.h, so the vectoriser loses
        # little. -ffp-contract=off is explicit, as on the host (wasm32 has no
        # scalar FMA today, but relaxed-SIMD would add one). -fno-math-errno
        # stays: emscripten's libm never sets errno, and without it clang
        # keeps a libcall around sqrt; the result is the same correctly
        # rounded sqrt either way.
        # -flto: five small TUs; lets calculateWaterForce etc. inline across
        # forces.cpp / bindings.cpp. Also passed at link (below).
        set(EM_COMPILE_FLAGS
            -O3
            -ffp-contract=off
            -fno-math-errno
            -flto
            -funroll-loops
            # SIMD: the SWE stepper (incl. the HLL faces, #467), Euler in
            # particles.cpp, optional chores.
            -msimd128
            -mbulk-memory
        )
        target_compile_options(watershed_compute PRIVATE
            ${EM_COMPILE_FLAGS}
            -fno-exceptions
            -fno-rtti
        )
        target_compile_options(watershed_native PRIVATE
            ${EM_COMPILE_FLAGS}
            -fno-exceptions
            -fno-rtti
        )
        set(EM_VOICE_COMPILE_FLAGS ${EM_COMPILE_FLAGS} -fno-exceptions -fno-rtti)
    endif()

    # Fixed 16 MB heap, no growth. The live data is ~1 MB at most: the
    # largest SWE budget (128x80 cells x 4 planes, 160 KiB) plus its solver
    # and scroll scratch (~0.5 MB, sized up front by
    # reserveShallowWaterScratch), particle SoAs (36 B per particle), the
    # routing chain and chore scratch; plus 64 KiB of stack and the static
    # data.
    # 16 MB is >10x that. Growth was the only reason every TS heap view had
    # to be rebound (#415): it replaced the ArrayBuffer and silently detached
    # views made before it. With a fixed heap a view made at bind or
    # allocation time stays valid for the module's life.
    # ABORTING_MALLOC defaults to 1 without growth (a failed malloc aborts the
    # module); 0 keeps malloc returning NULL, which the TS binding turns into
    # WasmHeapExhaustedError — the over-budget signal.
    math(EXPR INITIAL_MEMORY_BYTES "16 * 1024 * 1024")

    if(NOT CMAKE_BUILD_TYPE STREQUAL "Debug")
        # -flto at link matches the compile flag above; --closure 1 minifies
        # the glue (_ws_* / HEAP* / createWatershedNative are exported names
        # and survive it).
        #
        # --emit-symbol-map (#502, linked below for both build types): a release trap reads `wasm-function[N]` (no
        # name section ships). The map is `N:name` per line, written next to the
        # glue as watershed_native.js.symbols; build.sh moves it out of public/
        # (emscripten/watershed_native.symbols, committed with the pair) and Vite
        # copies it into build-sourcemaps/ next to the JS maps (#465 B).
        # scripts/wasm-symbolicate.mjs maps a field stack with it.
        # -sSTRICT: no deprecated settings or implicit legacy runtime exports;
        # everything the loader uses is named on the link line below. STRICT also
        # stops assuming a main(): --no-entry says there is none.
        target_link_options(watershed_native PRIVATE "SHELL:-flto" "SHELL:--closure 1" "SHELL:-s STRICT=1" "SHELL:--no-entry")
    endif()

    # No FILESYSTEM: nothing touches files. emmalloc: a handful of long-lived
    # grid / SoA blocks, so the small allocator beats dlmalloc on size.
    # DYNAMIC_EXECUTION=0: the glue may not eval / new Function — the CSP
    # claim (script-src 'self' 'wasm-unsafe-eval', WASM.md) checked at link
    # time. SUPPORT_LONGJMP=0: no setjmp, so no longjmp runtime can be linked.
    # Both are byte-for-byte no-ops on today's pair; they make a future need
    # for either a link error instead of a silent change. (SUPPORT_ERRNO=0 was
    # deprecated and a no-op from emcc 3.1.56: its setErrNo library is gone.)
    target_link_options(watershed_native PRIVATE
        "SHELL:${EM_OPT_FLAGS}"
        "SHELL:-s WASM_BIGINT=1"
        "SHELL:-s FILESYSTEM=0"
        "SHELL:-s DYNAMIC_EXECUTION=0"
        "SHELL:-s SUPPORT_LONGJMP=0"
        "SHELL:-s MALLOC=emmalloc"
        "SHELL:-s ALLOW_MEMORY_GROWTH=0"
        "SHELL:-s ABORTING_MALLOC=0"
        "SHELL:-s INITIAL_MEMORY=${INITIAL_MEMORY_BYTES}"
        "SHELL:-s EXPORTED_RUNTIME_METHODS=HEAPF32,HEAP32,HEAPU8"
        # The Module options wasmLoader.ts passes (#467). Named explicitly: emcc
        # 4.x+ dropped wasmBinary from the default list, so without this a newer
        # glue silently ignores the verified bytes and fetches the wasm again.
        "SHELL:-s INCOMING_MODULE_JS_API=wasmBinary,locateFile"
        "SHELL:-s EXPORT_ES6=1"
        "SHELL:-s MODULARIZE=1"
        "SHELL:-s EXPORT_NAME='createWatershedNative'"
        # No --bind (#467): the ws_* exports are EMSCRIPTEN_KEEPALIVE C functions,
        # bound in TS from the generated WASM_ABI table (abi.def, #575). RTTI is a
        # compile-time flag (above); there is no link-time -fno-rtti.
        # Both build types (#502): Debug's own map lets the symbolicate path be
        # tested against a binary that really traps (ws_trapTest).
        "SHELL:--emit-symbol-map"
        "SHELL:-s ENVIRONMENT='${EM_ENVIRONMENT}'"
    )

    set(WATERSHED_OUTPUT_DIR "${CMAKE_SOURCE_DIR}/../public" CACHE PATH "Directory for watershed_native.js/.wasm")
    set_target_properties(watershed_native PROPERTIES
        RUNTIME_OUTPUT_DIRECTORY "${WATERSHED_OUTPUT_DIR}"
    )

    # watershed_voice.wasm — the river voice for the AudioWorklet (WASM.md,
    # watershed_voice). Same FP model and language as watershed_native (the
    # host smoke and the shipped module compute the same buffer: voice_digest.h).
    # STANDALONE_WASM with no entry: no JS glue and no imports at all, so the
    # worklet instantiates it with an empty import object — there is no
    # emscripten runtime in an AudioWorkletGlobalScope to lean on. The heap is
    # fixed and tiny: one voice is ~4 KiB of state, the frame and output
    # buffers ~1.3 KiB; 256 KiB holds that, 16 KiB of stack and the static
    # data many times over. No growth (a view the worklet makes once stays
    # valid), emmalloc, a failed malloc returns NULL (createVoice → 0, the
    # worklet stays silent).
    add_executable(watershed_voice voice_bindings.cpp)
    target_link_libraries(watershed_voice PRIVATE watershed_voice_core)
    target_compile_options(watershed_voice_core PRIVATE ${EM_VOICE_COMPILE_FLAGS})
    target_compile_options(watershed_voice PRIVATE ${EM_VOICE_COMPILE_FLAGS} ${WATERSHED_WARNINGS})
    set_target_properties(watershed_voice PROPERTIES SUFFIX ".wasm")
    # Debug keeps the name section and DWARF but no ASSERTIONS: they pull in
    # stdio, and a module with WASI imports could not stand in for the shipped
    # one in the worklet. (No libc++ hardening for the same reason; the host
    # sanitizer and fuzz builds bounds-check this TU instead.)
    if(CMAKE_BUILD_TYPE STREQUAL "Debug")
        target_link_options(watershed_voice PRIVATE "SHELL:-O0 -g3 -s ASSERTIONS=0")
    else()
        target_link_options(watershed_voice PRIVATE "SHELL:-O3" "SHELL:-flto")
    endif()
    target_link_options(watershed_voice PRIVATE
        "SHELL:-s STANDALONE_WASM=1"
        "SHELL:--no-entry"
        "SHELL:-s STRICT=1"
        "SHELL:-s FILESYSTEM=0"
        "SHELL:-s SUPPORT_LONGJMP=0"
        "SHELL:-s MALLOC=emmalloc"
        "SHELL:-s ALLOW_MEMORY_GROWTH=0"
        "SHELL:-s ABORTING_MALLOC=0"
        "SHELL:-s INITIAL_MEMORY=256KB"
        "SHELL:-s STACK_SIZE=16KB"
        "SHELL:--emit-symbol-map"
    )
    set(WATERSHED_VOICE_OUTPUT_DIR "${CMAKE_SOURCE_DIR}/../src/systems/audio/riverVoice"
        CACHE PATH "Directory for watershed_voice.wasm")
    set_target_properties(watershed_voice PROPERTIES
        RUNTIME_OUTPUT_DIRECTORY "${WATERSHED_VOICE_OUTPUT_DIR}"
    )
else()
    # Native host build — clangd / host smoke. No -s flags, no -ffast-math.
    # -ffp-contract=off keeps FMA contraction out of the golden path so
    # host_smoke.cpp results stay bit-reproducible; see the FP contract note
    # on the Emscripten branch above (#404).
    #
    # Same language as the wasm (#575): -fno-exceptions -fno-rtti on every host
    # target too, so the smoke, the sanitizers and the fuzzers test the dialect
    # that ships (a throw or a typeid that compiled on the host used to be a
    # wasm-only error). The optimisation level stays -O2 here, -O3 there: the
    # digest (native_digest.h) pins that both compute the same bits.
    set(WATERSHED_HOST_LANG -fno-exceptions -fno-rtti)
    add_executable(watershed_host_smoke host_smoke.cpp)
    target_link_libraries(watershed_host_smoke PRIVATE watershed_compute watershed_voice_core)
    target_compile_options(watershed_compute PRIVATE -O2 -ffp-contract=off ${WATERSHED_HOST_LANG})
    target_compile_options(watershed_voice_core PRIVATE -O2 -ffp-contract=off ${WATERSHED_HOST_LANG})
    # Host-only instrumentation (#575 D): the dry-front clamp probe in host_smoke.
    # It records, never writes the field: the digest is unchanged with it on.
    target_compile_definitions(watershed_compute PUBLIC WATERSHED_SWE_DIAGNOSTICS=1)
    target_compile_options(watershed_host_smoke PRIVATE -O2 -ffp-contract=off ${WATERSHED_HOST_LANG} ${WATERSHED_WARNINGS})

    # #467: the C ABI trusts JS for every pointer and width * height. Host-only
    # checks for that trust:
    #   WATERSHED_SANITIZE=ON  host smoke under ASan + UBSan (pnpm test:native:sanitize)
    #   WATERSHED_FUZZ=ON      libFuzzer targets over every entry-point family —
    #                          swe, chores, forces (+ particles), routing
    #                          (clang; pnpm test:native:fuzz). Implies the sanitizers.
    option(WATERSHED_SANITIZE "Host build with -fsanitize=address,undefined" OFF)
    option(WATERSHED_FUZZ "Build the libFuzzer targets (clang only)" OFF)
    if(WATERSHED_SANITIZE OR WATERSHED_FUZZ)
        # _GLIBCXX_ASSERTIONS bounds-checks std::span / vector indexing.
        set(WATERSHED_SAN_FLAGS -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer -g
            -D_GLIBCXX_ASSERTIONS)
        target_compile_options(watershed_compute PRIVATE ${WATERSHED_SAN_FLAGS})
        target_compile_options(watershed_voice_core PRIVATE ${WATERSHED_SAN_FLAGS})
        target_compile_options(watershed_host_smoke PRIVATE ${WATERSHED_SAN_FLAGS})
        target_link_options(watershed_host_smoke PRIVATE ${WATERSHED_SAN_FLAGS})
    endif()
    if(WATERSHED_FUZZ)
        if(NOT CMAKE_CXX_COMPILER_ID MATCHES "Clang")
            message(FATAL_ERROR "WATERSHED_FUZZ needs clang (libFuzzer): -DCMAKE_CXX_COMPILER=clang++")
        endif()
        target_compile_options(watershed_compute PRIVATE -fsanitize=fuzzer-no-link)
        target_compile_options(watershed_voice_core PRIVATE -fsanitize=fuzzer-no-link)
        # One target per entry-point family (#502); pnpm test:native:fuzz runs each.
        # voice is the river voice's module (river_voice_fuzz.cpp).
        foreach(fuzz_target swe chores forces routing voice)
            if(fuzz_target STREQUAL "voice")
                add_executable(watershed_voice_fuzz river_voice_fuzz.cpp)
                target_link_libraries(watershed_voice_fuzz PRIVATE watershed_voice_core)
            else()
                add_executable(watershed_${fuzz_target}_fuzz ${fuzz_target}_fuzz.cpp)
                target_link_libraries(watershed_${fuzz_target}_fuzz PRIVATE watershed_compute)
            endif()
            target_compile_options(watershed_${fuzz_target}_fuzz PRIVATE
                -O1 -ffp-contract=off ${WATERSHED_HOST_LANG} -fsanitize=fuzzer ${WATERSHED_SAN_FLAGS} ${WATERSHED_WARNINGS})
            target_link_options(watershed_${fuzz_target}_fuzz PRIVATE -fsanitize=fuzzer ${WATERSHED_SAN_FLAGS})
        endforeach()
    endif()

    # Keep the host fallback for machines without emsdk, but never overwrite
    # native:compdb's WASM symlink (including through its target).
    if(NOT WATERSHED_SANITIZE AND NOT WATERSHED_FUZZ)
        add_custom_target(sync_compile_commands ALL
            COMMAND ${CMAKE_COMMAND}
                "-DSOURCE=${CMAKE_BINARY_DIR}/compile_commands.json"
                "-DDESTINATION=${CMAKE_SOURCE_DIR}/compile_commands.json"
                -P "${CMAKE_SOURCE_DIR}/sync_compile_commands.cmake"
            COMMENT "Sync host compile_commands.json for clangd"
            VERBATIM
        )
    endif()
endif()
