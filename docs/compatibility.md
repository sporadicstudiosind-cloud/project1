# Compatibility

## BeamNG.drive

| Version | Renderer | Status |
| --- | --- | --- |
| 0.39 and newer | Direct3D 12 (default on Windows) | Supported |
| 0.39 and newer | Direct3D 11 (`-gfx d3d11`) | **Not supported** — AMD's FidelityFX API has no DX11 backend |
| 0.39 and newer | Vulkan | **Not supported** — the FSR SDK 2.3.0 `ffx-api` ships a DX12 backend only |
| Older than 0.39, launched with `-gfx d3d12` | Direct3D 12 | Untested; the mod runs and says so |
| Linux (native) | Vulkan | **Not supported** |

The check is on the renderer actually in use, not the version number: a user on
an older build who forces D3D12 is allowed through with a warning, and a user on
a current build who forces DX11 is refused with an explanation.

## Graphics API requirements

Direct3D 12, feature level 11_0 or better, Shader Model 6.0 or better, wave
operations. BeamNG's own D3D12 renderer already requires all of these, so any
machine running BeamNG on D3D12 qualifies; the mod verifies rather than assumes.

## GPUs

| GPU | FSR 3.1 upscaling | FSR 4 upscaling | FSR 3 frame gen | FSR 4 frame gen |
| --- | --- | --- | --- | --- |
| Radeon RX 9000 series (RDNA 4) | Supported | **Supported** | Supported | **Supported** |
| Radeon RX 7000 / 6000 / 5000 | Supported | Unsupported (needs RDNA 4) | Supported | Unsupported |
| GeForce RTX / GTX (DX12, SM 6.0+) | Supported | Unsupported | **Experimental** | Unsupported |
| Intel Arc (DX12, SM 6.0+) | Supported | Unsupported | **Experimental** | Unsupported |
| WARP / Basic Render Driver | Unsupported | Unsupported | Unsupported | Unsupported |

FSR 4 rows are not inferred from the GPU name. The mod asks AMD's runtime which
providers exist for the running device and reports what it is told; the vendor
is used only to phrase the reason when a provider is absent.

"Experimental" for cross-vendor frame generation means it runs but AMD validates
the frame-generation swapchain on Radeon, so pacing and latency behaviour may
differ.

## Feature support, in detail

| Feature | Status | Note |
| --- | --- | --- |
| FSR 3.1.x upscaling | Supported | All quality modes |
| FSR 4.x upscaling | Supported on RDNA 4 | Selected via version override |
| Quality modes (Native/Quality/Balanced/Performance/Ultra Performance) | Supported | Ratios 1.0/1.5/1.7/2.0/3.0 |
| RCAS sharpening | Supported | |
| FSR 3 / FSR 4 frame generation | **Experimental** | Runs; degraded by missing camera pose and hudless colour |
| Frame pacing tuning | Supported | All five `FfxApiSwapchainFramePacingTuning` fields |
| Upscaler tuning keys | Supported | All five `FFX_API_CONFIGURE_UPSCALE_KEY_*` |
| Auto mode | Supported | Picks the newest usable provider |
| Hardware detection | Supported | DXGI adapter + D3D12 feature queries + provider enumeration |
| HDR | **Experimental** | Detected from the swapchain colour space; can be forced off |
| Reactive mask | **Not implemented** | BeamNG exposes no transparency/reactivity information |
| Camera jitter | **Not available** | See `docs/feasibility.md` §5 |
| Hudless colour | **Not available** | BeamNG composites its UI into the back buffer |
| Per-frame camera pose for FG | **Not available** | No per-frame channel out of the Lua sandbox |
| Dynamic resolution | Not implemented | BeamNG has no dynamic-resolution path to follow |

## Software

* Windows 10 or 11, 64-bit.
* AMD FidelityFX binaries from AMD FSR SDK 2.3.0 (see the README).
* A GPU driver new enough to expose the FSR 4 provider, if FSR 4 is wanted.
