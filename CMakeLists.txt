cmake_minimum_required(VERSION 3.21)
project(beamng_fsr VERSION 0.1.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

option(BFSR_BUILD_TESTS "Build the host-side unit tests" ON)
set(BFSR_FIDELITYFX_SDK_DIR "" CACHE PATH
    "Path to Kits/FidelityFX inside a checkout of GPUOpen-LibrariesAndSDKs/FidelityFX-SDK. \
Only needed to build the ABI conformance test; the mod itself never includes AMD headers.")

if(MSVC)
  add_compile_options(/W4 /permissive- /Zc:__cplusplus /utf-8)
  add_compile_definitions(NOMINMAX WIN32_LEAN_AND_MEAN)
else()
  add_compile_options(-Wall -Wextra -Wno-unknown-pragmas)
endif()

# ---------------------------------------------------------------------------
# bfsr_core - everything that does not need Direct3D.
#
# Kept platform-independent on purpose: it is where the configuration parser,
# the capability rules, the provider selection and the quality arithmetic live,
# and those are exactly the parts worth testing on a build machine with no GPU.
# ---------------------------------------------------------------------------
add_library(bfsr_core STATIC
  src/core/result.cpp
  src/core/log.cpp
  src/core/json.cpp
  src/core/settings.cpp
  src/fsr/ffx_api_abi.cpp
  src/fsr/provider.cpp
  src/fsr/quality.cpp
  src/fsr/runtime.cpp
  src/hardware/gpu_info.cpp
  src/hardware/capability.cpp
  src/beamng/version.cpp
  src/beamng/bridge.cpp
  src/renderer/scene_classifier.cpp
)
target_include_directories(bfsr_core PUBLIC src)
target_compile_definitions(bfsr_core PUBLIC
  BFSR_VERSION_STRING="${PROJECT_VERSION}")

if(WIN32)
  target_link_libraries(bfsr_core PUBLIC version shell32)
endif()

# ---------------------------------------------------------------------------
# beamngfsr - the module BeamNG loads.
#
# Built as dxgi.dll: BeamNG resolves DXGI from its own directory first, so
# dropping this next to the executable makes the game load it, and we forward
# every export to the real system dxgi.dll. Deleting the file uninstalls the
# mod completely. No process injection, no patching of the game.
# ---------------------------------------------------------------------------
if(WIN32)
  add_library(beamngfsr SHARED
    src/entry/dllmain.cpp
    src/entry/dxgi_exports.cpp
    src/fsr/format_map.cpp
    src/fsr/upscaler_ffx.cpp
    src/fsr/frame_generator_ffx.cpp
    src/renderer/system_dxgi.cpp
    src/renderer/dxgi_proxy.cpp
    src/renderer/swapchain_proxy.cpp
    src/renderer/resource_registry.cpp
    src/renderer/present_pipeline.cpp
    src/renderer/mod_instance.cpp
  )
  target_link_libraries(beamngfsr PRIVATE bfsr_core d3d12 dxgi dxguid)
  set_target_properties(beamngfsr PROPERTIES
    OUTPUT_NAME "dxgi"
    PREFIX ""
    CXX_VISIBILITY_PRESET hidden)
  if(MINGW)
    # Match the MSVC ABI expectations of the game process: no libgcc/libstdc++
    # runtime dependency, and DEF-driven exports so the forwarded DXGI symbols
    # keep their exact undecorated names.
    target_link_options(beamngfsr PRIVATE
      -static-libgcc -static-libstdc++ -Wl,--enable-stdcall-fixup
      "${CMAKE_CURRENT_SOURCE_DIR}/src/entry/dxgi.def")
  else()
    target_link_options(beamngfsr PRIVATE
      "/DEF:${CMAKE_CURRENT_SOURCE_DIR}/src/entry/dxgi.def")
  endif()
endif()

# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------
if(BFSR_BUILD_TESTS)
  enable_testing()
  add_executable(bfsr_tests
    tests/test_main.cpp
    tests/test_json.cpp
    tests/test_settings.cpp
    tests/test_provider.cpp
    tests/test_quality.cpp
    tests/test_capability.cpp
    tests/test_beamng.cpp
    tests/test_scene_classifier.cpp
  )
  target_link_libraries(bfsr_tests PRIVATE bfsr_core)
  target_include_directories(bfsr_tests PRIVATE src tests)
  add_test(NAME bfsr_tests COMMAND bfsr_tests)
endif()

if(BFSR_FIDELITYFX_SDK_DIR)
  # Compile-only: proves src/fsr/ffx_api_abi.h describes the same binary
  # interface as AMD's shipped headers.
  add_library(bfsr_ffx_abi_conformance OBJECT tests/ffx_abi_conformance.cpp)
  target_include_directories(bfsr_ffx_abi_conformance PRIVATE src "${BFSR_FIDELITYFX_SDK_DIR}")
  message(STATUS "FidelityFX ABI conformance test enabled (${BFSR_FIDELITYFX_SDK_DIR})")
endif()
