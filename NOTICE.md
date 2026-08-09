# Third-party notices

## AMD FidelityFX SDK / AMD FSR SDK

This project **does not contain, vendor, or redistribute any AMD source code,
headers, or binaries.** Not one file from the AMD FSR SDK is committed to this
repository.

`beamng-fsr` calls into AMD's *pre-built, AMD-signed* FidelityFX API libraries
at runtime:

| File | Role |
| --- | --- |
| `amd_fidelityfx_loader_dx12.dll` | FidelityFX API entry point (`ffxCreateContext`, `ffxDispatch`, …) |
| `amd_fidelityfx_upscaler_dx12.dll` | FSR upscaling providers (FSR 3.1.x, FSR 4.x) |
| `amd_fidelityfx_framegeneration_dx12.dll` | FSR Frame Generation providers and the frame-generation swapchain |

Those files are obtained by the end user (or by `tools/fetch_fidelityfx.py`)
directly from AMD's official distribution:

<https://github.com/GPUOpen-LibrariesAndSDKs/FidelityFX-SDK>

The AMD FSR SDK licence (`Kits/FidelityFX/docs/license.md` in AMD's
distribution) grants redistribution rights **in binary form only** and
prohibits reverse engineering. `beamng-fsr` therefore:

* never copies AMD source or headers into this repository;
* re-declares only the small, stable subset of the FidelityFX **API ABI** it
  needs (plain C structs and enum constants) in `src/fsr/ffx_api_abi.h`, which
  is an interoperability declaration written from the public API contract, in
  the same way any header that describes an external C ABI is;
* loads AMD's signed DLLs at runtime via `LoadLibrary`/`GetProcAddress` and
  never patches, modifies, or disassembles them.

AMD, Radeon, FidelityFX, and FSR are trademarks of Advanced Micro Devices, Inc.
This project is not affiliated with, endorsed by, or sponsored by AMD.

## BeamNG.drive

BeamNG.drive is a product of BeamNG GmbH. This project contains no BeamNG code
or assets. The BeamNG-side component is an ordinary user mod written against
BeamNG's publicly documented Lua and PostEffect modding interfaces
(<https://documentation.beamng.com/modding/postfx/>).

BeamNG and BeamNG.drive are trademarks of BeamNG GmbH. This project is not
affiliated with, endorsed by, or sponsored by BeamNG GmbH.

## Microsoft

Direct3D 12 and DXGI headers are supplied by the compiler toolchain (Windows
SDK when building with MSVC, mingw-w64's headers when cross-compiling). None
are redistributed here.
