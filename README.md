# beamng-fsr

AMD FidelityFX Super Resolution (FSR 3.1 and FSR 4) upscaling and frame
generation for BeamNG.drive on Direct3D 12.

> **Read this first.** BeamNG does not expose everything a correct FSR
> integration needs. FSR really runs here — AMD's signed runtime, real
> providers, real dispatches, real frame-generation swapchain — but two inputs
> are missing from the engine and the result is not equivalent to a first-party
> integration. What works, what is degraded, and what is impossible are set out
> in [`docs/feasibility.md`](docs/feasibility.md). Nothing in this README claims
> a capability the source does not implement.

## What it does

* **Upscaling** with AMD's real FidelityFX runtime — FSR 3.1.x and, on RDNA 4
  Radeon hardware, FSR 4.x. The choice genuinely selects a different runtime
  through the API's version-override mechanism.
* **Quality modes** Native AA (1.0×), Quality (1.5×), Balanced (1.7×),
  Performance (2.0×) and Ultra Performance (3.0×), with optional RCAS
  sharpening.
* **Frame generation** via AMD's frame-generation swapchain (FSR 3 FG and, on
  RDNA 4, FSR 4 FG), including the five frame-pacing tuning parameters.
  **Experimental** — see the limitations below.
* **Hardware detection** that asks AMD's runtime what the actual `ID3D12Device`
  can do, then explains in plain language why anything is missing.
* **Auto mode** that picks the newest provider the machine can actually run.
* **An in-game configuration app** and a human-editable `config.json`.
* **Graceful failure** everywhere: any problem disables the smallest possible
  feature and leaves BeamNG playable.

## What it does not do

* **No projection jitter.** BeamNG gives mods no way to jitter the camera
  projection, and jitter is what lets FSR reconstruct sub-pixel detail. FSR is
  told the jitter is zero rather than being fed a sequence the renderer is not
  applying. Expect a good temporal upscale, not reference-quality FSR.
* **No hudless colour buffer.** BeamNG composites its UI into the same buffer as
  the scene, so the HUD is upscaled and interpolated with everything else.
* **No per-frame camera pose for frame generation.** The only channel out of
  BeamNG's Lua sandbox is a file polled a few times a second, which is not a
  per-frame channel.
* **No reactive or transparency masks.** BeamNG exposes no such information.
* **DX11, Vulkan and Linux are not supported.** AMD's FidelityFX API ships a
  DirectX 12 backend only.

## Supported versions

| | |
| --- | --- |
| BeamNG.drive | 0.39+ on Direct3D 12 (the Windows default since 0.39) |
| OS | Windows 10 / 11, 64-bit |
| GPU | Any Direct3D 12 GPU with Shader Model 6.0 and wave ops, for FSR 3.1. FSR 4 needs a Radeon RX 9000 series (RDNA 4). |
| AMD SDK | AMD FSR SDK 2.3.0 binaries |

The full matrix is in [`docs/compatibility.md`](docs/compatibility.md).

## Installation

**1. Get the AMD binaries.** They are not redistributed here — AMD's licence
permits binary redistribution only and this repository contains no AMD files.

```
python3 tools/fetch_fidelityfx.py --dest dist/fidelityfx
```

That copies `amd_fidelityfx_loader_dx12.dll`, `amd_fidelityfx_upscaler_dx12.dll`
and `amd_fidelityfx_framegeneration_dx12.dll` out of AMD's official
distribution. You can also take them from your own SDK checkout with
`--sdk-dir`.

**2. Install the native module.** Copy `dxgi.dll` (see
[`docs/building.md`](docs/building.md)) and the three AMD DLLs into BeamNG's
`Bin64` folder, next to `BeamNG.drive.x64.exe`.

Windows resolves DXGI from the application directory before System32, so BeamNG
loads our copy; it loads the genuine library from System32 and forwards every
export. No injection, no patching of BeamNG, nothing hidden.

**3. Install the in-game mod.**

```
python3 tools/package_mod.py --out dist/beamng-fsr.zip
```

Drop `beamng-fsr.zip` into `<BeamNG userfolder>/mods/` and enable it. It adds
the configuration app and publishes camera parameters the native module needs.

**4. Set BeamNG's resolution.** BeamNG has no render-scale setting, so its
window resolution *is* the render resolution. The app shows the resolution to
pick for the quality mode you chose — e.g. for a 4K display at Quality, set
BeamNG to 2560×1440.

**5. Launch on Direct3D 12** (the default; `-gfx d3d12` to be explicit).

## Configuration

`<BeamNG userfolder>/settings/fsr/config.json`, editable by hand or through the
in-game app; changes are picked up live. Every key maps to something the code
acts on — there are no decorative settings. Malformed values are clamped and
reported, and a malformed file leaves the previous settings in place.

```jsonc
{
  "enabled": true,
  "upscaler": "auto",              // off | auto | fsr3 | fsr4
  "quality": "quality",            // native | quality | balanced | performance | ultra_performance
  "hdr": "auto",                   // auto | on | off
  "sharpening": { "enabled": false, "strength": 0.5 },
  "frame_generation": {
    "mode": "off",                 // off | auto | fsr3 | fsr4
    "async_compute": true,
    "pacing": { "safety_margin_ms": 0.1, "variance_factor": 0.1 }
  },
  "depth": { "inverted": false, "infinite_far_plane": false },
  "tuning": { "enabled": false },  // the five FidelityFX upscaler tuning keys
  "debug": { "upscaler_debug_view": false, "fg_pacing_lines": false },
  "logging": { "level": "info" }   // off | error | warn | info | debug | trace
}
```

## Performance expectations

Upscaling saves GPU time in proportion to the pixel-count reduction (Quality
renders 44% of the pixels, Performance 25%), minus FSR's own cost, which is a
few tenths of a millisecond to low single-digit milliseconds depending on GPU
and output resolution. It does nothing for a CPU-bound scene — and BeamNG is
frequently CPU-bound, because the soft-body physics is the expensive part. If
your frame rate does not move, check whether the GPU was ever the limit.

Frame generation raises presented frames, not responsiveness: input latency does
not improve and can get slightly worse. BeamNG's own FPS counter cannot see
generated frames, so it will keep reporting the rendered rate.

**No performance numbers are quoted here because none have been measured.** No
part of this project has been run against BeamNG on a GPU; see the build status
below.

## Diagnostics

The in-game app shows the detected GPU and driver, the graphics API, the BeamNG
version, the capability matrix with reasons, the active provider and quality
mode, render and output resolutions, VRAM used by each effect, and whether
depth, motion vectors and jitter were found. The same data is in
`settings/fsr/status.json`. AMD's debug views (upscaler debug view, FG tear
lines, reset indicators, pacing lines) are exposed as configuration switches.

Logs: `settings/fsr/beamng-fsr.log`. See
[`docs/troubleshooting.md`](docs/troubleshooting.md).

## Uninstalling

Delete `dxgi.dll` from `Bin64` and disable the mod zip. Nothing else in BeamNG
is modified.

## Build status

Verified in this repository:

* `dxgi.dll` compiles and links for x86-64 Windows (mingw-w64 GCC 13, C++20),
  exporting the thirteen DXGI entry points and importing neither `dxgi.dll` nor
  `d3d12.dll`.
* 65 host unit tests pass, covering configuration parsing and clamping, the
  capability matrix, provider selection, quality/jitter arithmetic, BeamNG
  version and compatibility logic, the bridge documents and the scene-input
  classifier.
* The FidelityFX ABI conformance test compiles against AMD FSR SDK 2.3.0:
  every struct size, member offset and constant in `src/fsr/ffx_api_abi.h`
  matches AMD's shipped headers.
* `Halton()` and the jitter phase count are byte-for-byte the algorithms in
  AMD's `ffx_fsr3upscaler.cpp`.

**Not verified:** nothing has been run against BeamNG.drive or on a GPU. There
is no Windows machine, no GPU and no copy of BeamNG in the environment this was
built in. Runtime behaviour — whether the scene-input classifier picks the right
textures in a real BeamNG frame, image quality, performance, frame pacing — is
untested. Treat the runtime path as unproven until someone runs it.

## Documentation

* [`docs/feasibility.md`](docs/feasibility.md) — what is possible, what is not, and why
* [`docs/architecture.md`](docs/architecture.md) — how the two halves fit together
* [`docs/compatibility.md`](docs/compatibility.md) — hardware and software matrix
* [`docs/building.md`](docs/building.md) — build and test
* [`docs/troubleshooting.md`](docs/troubleshooting.md) — diagnosing problems

## Licensing

This project is MIT licensed (`LICENSE`). It contains no AMD and no BeamNG code;
see [`NOTICE.md`](NOTICE.md) for what is used and under what terms.

AMD, Radeon, FidelityFX and FSR are trademarks of Advanced Micro Devices, Inc.
BeamNG and BeamNG.drive are trademarks of BeamNG GmbH. This project is not
affiliated with, endorsed by, or sponsored by either company.
