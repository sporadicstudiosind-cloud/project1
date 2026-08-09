# Architecture

## Two halves that never call each other

```
  BeamNG.drive process
  ┌──────────────────────────────────────────────────────────────────┐
  │  Lua sandbox                    │  native module (dxgi.dll)       │
  │  ───────────────────────────────┼──────────────────────────────── │
  │  mod/lua/ge/extensions/         │  DXGI proxy + swapchain proxy   │
  │    beamngFsr.lua                │  D3D12 observation              │
  │  mod/ui/.../BeamNGFSR (app)     │  FidelityFX API integration     │
  │            │                    │            │                    │
  │            └──── config.json ───┼────────────┘                    │
  │            └──── game.json ─────┼────────────┘                    │
  │            ◄──── status.json ───┼────────────┘                    │
  └──────────────────────────────────────────────────────────────────┘
```

They are separate because they have to be: BeamNG's Lua sandbox denies
`ffi.load`, so no call can cross in either direction. Three JSON files under
`<BeamNG userfolder>/settings/fsr/` carry everything: settings down, game state
across, status back up. Files are written to a temporary name and renamed, so a
reader never sees a half-written document.

## Native module

```
entry/          dxgi.dll exports; forwards the real DXGI, wraps new factories
renderer/       system_dxgi      loads %SystemRoot%\System32\dxgi.dll
                dxgi_proxy       vtable hook on CreateSwapChainForHwnd
                swapchain_proxy  IDXGISwapChain4 with render-res back buffers
                resource_registry D3D12 observation (creation, views, draws, barriers)
                scene_classifier  decides which textures are depth / velocity
                present_pipeline  per-frame FSR dispatch, command recording
                mod_instance      process-wide state: log, settings, runtime, caps
fsr/            ffx_api_abi      the FidelityFX C ABI, re-declared
                runtime          loads amd_fidelityfx_loader_dx12.dll
                provider         version enumeration and selection
                quality          quality modes, jitter sequence
                upscaler         IUpscaler: FfxUpscaler | DisabledUpscaler
                frame_generator  IFrameGenerator: FfxFrameGenerator | Disabled
                format_map       DXGI_FORMAT ↔ FidelityFX surface format
hardware/       gpu_info, capability matrix and Auto-mode decision
beamng/         version detection and compatibility, the file bridge
core/           result, log, json, settings
```

Nothing above `renderer/` knows about Direct3D. `core/`, `fsr/provider`,
`fsr/quality`, `hardware/` and `beamng/` build and run on any platform, which is
what makes them testable on a machine with no GPU.

## The frame

```
  BeamNG renders the frame into a mod-owned texture at RENDER resolution
      │  (the game believes this is the swapchain back buffer)
      ▼
  Present() on the proxy
      │
      ├─ poll config.json / game.json      (throttled, never per-frame I/O)
      ├─ rebuild effects if settings changed (after draining the GPU)
      ├─ classify this frame's observations → depth + velocity textures
      │     └─ ambiguous or missing → return false, no FSR this frame
      ├─ barrier: game buffer → shader resource, real buffer → UAV
      ├─ ffxDispatch(UPSCALE)              render res → output res
      ├─ ffxDispatch(FRAMEGENERATION_PREPARE_V2)   when FG is on
      ├─ barrier back to PRESENT, ExecuteCommandLists, fence
      ▼
  Present on the real swapchain (or on AMD's frame-generation swapchain,
  which paces generated frames between the real ones)
```

Ordering notes:

* **Upscaling happens after BeamNG has composited its UI**, because that is the
  only point a native module can reach. The consequence — a softer HUD, and no
  reactive mask for UI pixels — is stated in `docs/feasibility.md`, not papered
  over.
* **Frame generation replaces the swapchain**, so it is created together with
  it, in `SwapChainProxy::SetUpFrameGeneration`. It cannot be created later,
  which is why enabling it takes effect on the next resolution change rather
  than instantly.
* **No CPU/GPU readbacks and no per-frame allocations.** Three command
  allocators rotate behind a fence; the pipeline waits on a slot only when the
  GPU is more than three frames behind.

## Failure handling

Every failure disables the smallest thing that could be at fault:

| Failure | Result |
| --- | --- |
| System DXGI missing | exports return `DXGI_ERROR_UNSUPPORTED`; nothing else runs |
| Vtable hook fails | the module becomes a pure pass-through, logged once |
| Not Direct3D 12 | swapchain untouched; capability matrix explains why |
| FidelityFX DLLs missing | upscaler and FG stay off; BeamNG unaffected |
| Requested FSR generation unavailable | refused with a reason, never substituted |
| Upscaler context creation fails | `DisabledUpscaler` carrying the message |
| Depth/velocity not identified | no FSR this frame; the frame is not corrupted |
| 60 consecutive frames without FSR | the swapchain is resized back to the render resolution and the game presents its own frames for the rest of the session |
| Malformed `config.json` | previous settings kept, error logged and surfaced in the UI |

The last row matters: the mod is a `dxgi.dll` in a game's folder, so "fails
gracefully" has to mean "the user can still play".

## Extending it

Adding a future upscaling technology means one new `IUpscaler` implementation
and one entry in `ProviderRequest`; nothing else in the project knows which
implementation is live. The same holds for `IFrameGenerator`. If BeamNG later
exposes projection jitter, the change is in `present_pipeline.cpp` where
`availability.camera_jitter` is currently read from the bridge — the jitter
sequence itself is already implemented and tested.
