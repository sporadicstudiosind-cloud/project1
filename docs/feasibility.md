# Feasibility report

This document answers, with primary sources, whether AMD FidelityFX Super
Resolution can be integrated into BeamNG.drive, and what the honest limits are.
It was written before the implementation and updated as the implementation
proved or disproved each point. Where something is impossible, it says so.

## Summary

| Question | Answer |
| --- | --- |
| Can BeamNG expose everything FSR needs through official APIs? | **No.** |
| What renderer does BeamNG use? | Direct3D 12 by default on Windows since 0.39; Vulkan on Linux; DX11 as an obsolete fallback. |
| Is native FSR 3.1 possible? | **Yes**, on the D3D12 renderer, through AMD's signed FidelityFX API. |
| Is native FSR 4 possible? | **Yes**, on RDNA 4 Radeon hardware, selected through the same API's version-override mechanism. |
| Is FSR frame generation possible? | **Yes** in the sense that the swapchain can be replaced and the effect driven; **partially** in quality terms, because two of its inputs are unavailable. |
| Are motion vectors available? | The engine has them (`#VelocityBuffer`), but only to its own Lua PostEffect system. A native module must identify the texture heuristically. |
| Is depth available? | Same: `#prepass[Depth]` exists, same access problem. |
| Can temporal jitter be controlled? | **No.** This is the hard blocker. |
| Can the swapchain and device be reached? | **Yes**, by replacing `dxgi.dll` next to the executable. |
| What is fully supported? | Provider selection, context creation, dispatch, capability detection, configuration, frame-generation swapchain replacement, failure handling. |
| What is experimental? | Scene-input discovery, HDR, frame generation on non-Radeon GPUs. |
| What is impossible without changing BeamNG itself? | Projection jitter, an internal render scale, and a hudless colour buffer. |

## 1. What BeamNG's renderer actually is

BeamNG's own documentation states that **Direct3D 12 is the default BeamNG.drive
renderer on Windows starting with version 0.39**, requires feature level 11_0
through 12_2 with Shader Model 6.0+ and wave operations, and describes Direct3D
11 as "an obsolete fallback renderer". Vulkan is the renderer on Linux.
([Direct3D 12 Renderer](https://documentation.beamng.com/support/troubleshooting/direct3d12/),
[Vulkan Renderer](https://documentation.beamng.com/support/troubleshooting/vulkan/))

This matters because AMD's FSR SDK 2.3.0 ships its FidelityFX API with a
**DirectX 12 backend only** — `Kits/FidelityFX/api/include` contains `dx12/` and
nothing else. So:

* On the D3D12 renderer, FSR is possible.
* On the DX11 renderer, FSR 3.1/4 is **impossible**: there is no backend.
* On Linux/Vulkan, the current SDK does not expose a Vulkan path through
  `ffx-api`, so this mod is Windows/D3D12 only.

## 2. Which FSR versions exist, and how a version is selected

AMD FSR SDK 2.3.0 ("Redstone") contains FSR 2 (2.3.4), the FSR 3.1.5 upscaler,
the **FSR 4.1.1 ML upscaler**, FSR 3.1.6 frame generation, the 3.1.7
frame-generation swapchain and **FSR 4.0.1 ML frame generation**. FSR 4 requires
a Radeon RX 9000 series (RDNA 4) GPU; on other hardware AMD's loader falls back
to FSR 3.1.
([AMD FSR SDK](https://gpuopen.com/amd-fsr-sdk/),
[FSR 4 on GPUOpen](https://gpuopen.com/learn/amd-fsr4-gpuopen-release/))

The API exposes a single "upscale" effect. The implementation behind it is
chosen by querying `FFX_API_QUERY_DESC_TYPE_GET_VERSIONS` for the running
`ID3D12Device` and passing one of the returned ids back through
`ffxOverrideVersion`. Provider names arrive as bare `major.minor.patch` strings
(AMD builds them with a stringify macro over the provider's version numbers), so
the generation is the major component. **Selecting FSR 3 versus FSR 4 in this
mod's UI genuinely changes which of AMD's runtimes executes** — it is not a
label. `src/fsr/provider.cpp` implements the selection and
`tests/test_provider.cpp` pins the behaviour, including that an explicit request
for an unavailable generation fails rather than silently substituting another.

Because AMD filters the provider list by what the device can actually run,
provider presence — not a vendor string — is the authoritative capability test.
`src/hardware/capability.cpp` adds the *reason* a provider is missing so the UI
can explain itself.

## 3. Why a native module is unavoidable

BeamNG's mod system is Lua. Its Lua environment is sandboxed and a BeamNG
developer has stated plainly, in response to a request to load a native DLL,
that "our game is sandboxed for security reasons, so this will not be possible
in a proper way"; attempts produce `Sandbox: ffi.load denied when calling
package.loadlib`.
([BeamNG forum: Loading lua C dll?](https://www.beamng.com/threads/loading-lua-c-dll.88622/))

FSR is compute work driven by a C API in a signed DLL. A Lua mod cannot load it,
and BeamNG's documented `PostEffect` system is pixel-shader based — its own
documentation notes there is "no direct compute-shader support via generic Lua
`PostEffect`".
([BeamNG PostFX documentation](https://documentation.beamng.com/modding/postfx/))

So FSR must run in native code inside the game process, which means the mod has
to reach the D3D12 device and swapchain from outside the engine's mod API.

**The route chosen, and why:** a replacement `dxgi.dll` placed next to
BeamNG's executable. Windows resolves DXGI from the application directory before
System32, so the game loads it; we load the genuine library from System32 and
forward every export. This is the least invasive native option available:

* no process injection and no code running in any other process;
* no patching of BeamNG's files, memory or signatures;
* no anti-cheat interaction and no attempt to hide;
* the user opts in by copying one file, and uninstalls by deleting it.

Rejected alternatives: injecting into a running process (more invasive for no
benefit), a ReShade addon (adds a third-party runtime dependency and cannot
replace the swapchain, which frame generation requires), and an external
upscaler like Lossless Scaling (works on the final image only, which is not FSR).

## 4. Motion vectors and depth: present, but not reachable

BeamNG's PostFX documentation lists the named render targets a mod may sample,
including **`#VelocityBuffer` ("motion vectors for temporal effects")** and
**`#prepass[Depth]` (non-linear device depth)**, along with `#adaptedLum` for
exposure. The community TAA mod relies on exactly these, and notes that "in
order for the game engine to generate motion vectors, the lighting quality needs
to be set to at least low".
([PostFX docs](https://documentation.beamng.com/modding/postfx/),
[Temporal Anti Aliasing (Standalone)](https://www.beamng.com/resources/temporal-anti-aliasing-standalone.38879/))

The data therefore exists. What does not exist is a way to hand it to native
code: the Lua side cannot pass a pointer out, and the engine offers no other
channel.

What this project does instead: `src/renderer/resource_registry.cpp` observes
the D3D12 stream (resource creation, render-target and depth-stencil view
creation, `OMSetRenderTargets`, draw calls and resource barriers) and
`src/renderer/scene_classifier.cpp` decides which textures are the scene depth
buffer and the velocity target.

**This is the one heuristic component in the project and it is labelled
experimental everywhere it appears.** It is written to fail closed: candidates
must match the back-buffer resolution, must have been used for drawing, and must
beat the runner-up by a margin. When the evidence is ambiguous it reports
"cannot tell", and the pipeline then refuses to run FSR at all rather than
upscale from the wrong texture. `tests/test_scene_classifier.cpp` covers those
paths.

## 5. Temporal jitter: the hard blocker

FSR's temporal upscaler reconstructs detail by relying on the renderer applying
a sub-pixel offset to the projection matrix each frame, following a Halton
sequence whose length is `8 * (display/render)²`. The jitter used must then be
passed to `ffxDispatchDescUpscale::jitterOffset`.

**BeamNG exposes no way for a mod to jitter the projection matrix.** The PostFX
system binds a `projectionOffset` shader constant but provides no setter, and no
documented Lua API alters the camera's projection. The author of the community
TAA mod describes having to touch "the rendering pipelines or the camera" and
says the remaining problems "can't really be fixed without engine access".

There is no honest workaround. Offsetting the camera *position* is not the same
transformation and would corrupt parallax; adding sub-pixel offsets to the final
image is not jitter at all. So this mod:

* passes `jitterOffset = (0, 0)` and reports `jitter: unavailable`, because
  telling FSR about a sequence the renderer is not applying would be worse than
  telling it nothing;
* implements the full jitter sequence (`src/fsr/quality.cpp`, verified against
  AMD's `halton()` in `tests/test_quality.cpp`) and reads
  `applies_jitter` from the BeamNG-side mod, so the moment an engine release or
  another mod provides real jitter the path is already wired.

**Consequence, stated plainly:** without jitter FSR still runs and still uses
depth, motion vectors and its temporal history, but it cannot recover
sub-pixel detail the way a properly integrated FSR does. Expect a result closer
to a good temporal upscale than to the reference integration. This mod does not
claim otherwise.

## 6. Render resolution

BeamNG has no internal render-scale setting: its window resolution is its render
resolution. The mod therefore splits the two at the swapchain — the game keeps
rendering into buffers of the size it asked for, while the real swapchain is
created at the output resolution and FSR runs between them
(`src/renderer/swapchain_proxy.cpp`).

The practical consequence for the user is that **they must set BeamNG's own
resolution to the render resolution** for the chosen quality mode. The in-game
UI computes and displays it.

## 7. UI composition and frame generation

BeamNG composites its UI into the same back buffer as the 3D scene, and no
hudless colour buffer is exposed. That has two effects:

* **Upscaling:** the HUD is upscaled along with the scene, so text and gauges
  are softer than a native-resolution HUD. FSR's temporal history can also make
  moving HUD elements shimmer, because it has no reactive mask telling it which
  pixels are UI.
* **Frame generation:** `ffxConfigureDescFrameGeneration::HUDLessColor` is left
  empty and no UI resource is registered with the frame-generation swapchain,
  so the HUD is interpolated along with everything else. Expect artefacts on
  fast-moving UI. AMD's API supports doing this correctly; BeamNG does not
  supply the inputs.

Frame generation additionally wants per-frame camera position and orientation
(`ffxDispatchDescFrameGenerationPrepareV2::cameraPosition/Up/Right/Forward`).
Those change every frame, and the only channel to the BeamNG side is a JSON file
polled a few times a second — which is not a per-frame channel. They are passed
as zero and frame generation is documented as degraded rather than pretending
otherwise.

## 8. HDR

BeamNG's D3D12 renderer supports HDR on compatible systems. The mod detects the
swapchain colour space via `IDXGISwapChain3::SetColorSpace1` and sets
`FFX_UPSCALE_ENABLE_HIGH_DYNAMIC_RANGE` accordingly. Whether BeamNG's tone
mapping sits before or after the point we intercept has not been verified on
hardware, so HDR is reported as **experimental** and can be forced off in the
configuration rather than risking corrupted output.

## 9. What would make this a first-class integration

Three engine-side additions, in order of impact:

1. **Projection jitter under mod control** — a Lua-settable sub-pixel offset on
   the camera projection, applied before the scene renders. This alone lifts the
   result from "temporal upscale" to "real FSR".
2. **A render-scale setting** — render the 3D scene at a fraction of the
   back-buffer size, with the UI composited at full size afterwards. This fixes
   the soft HUD and removes the need for the swapchain proxy entirely.
3. **A documented way to expose the velocity, depth and hudless-colour targets
   to a native consumer** — which would delete the entire heuristic classifier.

Every one of these is BeamNG's to provide; none can be worked around from
outside the engine.
