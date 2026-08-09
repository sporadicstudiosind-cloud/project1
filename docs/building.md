# Building

## Requirements

| | Primary | Also supported |
| --- | --- | --- |
| Compiler | MSVC 19.36+ (Visual Studio 2022 17.6) | mingw-w64 GCC 13+ (cross-compiling from Linux) |
| Standard | C++20 | |
| CMake | 3.21+ | |
| SDK | Windows SDK 10.0.19041 or newer (`d3d12.h`, `dxgi1_6.h`) | mingw-w64 headers |

No third-party libraries are required to build. The AMD FidelityFX binaries are
a **runtime** dependency only — nothing in the build includes AMD headers.

## Windows (MSVC)

```
cmake -B build -A x64
cmake --build build --config Release
ctest --test-dir build -C Release
```

Produces `build/Release/dxgi.dll` and `build/Release/bfsr_tests.exe`.

## Cross-compiling from Linux

Used by CI so the Direct3D 12 code is compiled and linked on every change.

```
sudo apt-get install mingw-w64
cmake -B build-win -DCMAKE_TOOLCHAIN_FILE=cmake/toolchain-mingw-w64.cmake \
      -DCMAKE_BUILD_TYPE=Release -DBFSR_BUILD_TESTS=OFF
cmake --build build-win -j
```

## Host tests

The platform-independent half of the project — configuration, capability rules,
provider selection, quality arithmetic, the scene classifier — builds and runs
anywhere:

```
cmake -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --target bfsr_tests -j
./build/bfsr_tests
```

## FidelityFX ABI conformance test

`src/fsr/ffx_api_abi.h` re-declares AMD's C ABI rather than vendoring AMD's
headers (their licence permits binary redistribution only). To prove the
declarations are right, point CMake at a local SDK checkout:

```
git clone --depth 1 https://github.com/GPUOpen-LibrariesAndSDKs/FidelityFX-SDK.git /tmp/ffx

# AMD's DX12 headers include d3d12.h, so this needs a Windows-targeting
# compiler - MSVC natively, or the mingw toolchain when cross-compiling.
cmake -B build-abi -DCMAKE_TOOLCHAIN_FILE=cmake/toolchain-mingw-w64.cmake \
      -DBFSR_BUILD_TESTS=OFF -DBFSR_FIDELITYFX_SDK_DIR=/tmp/ffx/Kits/FidelityFX
cmake --build build-abi --target bfsr_ffx_abi_conformance
```

It is compile-only: it includes both AMD's headers and ours and `static_assert`s
that every struct size, member offset and constant matches. If it fails to
compile, the ABI has drifted and `ffx_api_abi.h` must be updated before
anything else.

**Run this after bumping the pinned SDK revision in
`tools/fetch_fidelityfx.py`.**

## Debug builds

`-DCMAKE_BUILD_TYPE=Debug` (or `--config Debug`) enables assertions in the
toolchain's runtime. Set `debug.ffx_debug_checking: true` in `config.json` to
turn on AMD's own parameter validation, and `logging.level: "trace"` for the
full call trace. Neither requires a rebuild.

## Packaging

```
python3 tools/fetch_fidelityfx.py --dest dist/fidelityfx
python3 tools/package_mod.py --out dist/beamng-fsr.zip
```
