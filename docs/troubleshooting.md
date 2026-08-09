# Troubleshooting

Start with the log: `<BeamNG userfolder>/settings/fsr/beamng-fsr.log`. It is
truncated at every launch and flushed on every line, so it survives a GPU hang.
Set `logging.level` to `debug` or `trace` in `config.json` for more; no rebuild
is needed.

## The in-game app says "Native module not detected"

The Lua half is running but `dxgi.dll` has not written `status.json`.

1. Check `dxgi.dll` is in BeamNG's `Bin64` folder, next to the executable.
2. Check BeamNG is on Direct3D 12 — launch option `-gfx d3d12`. On DX11 or
   Vulkan the mod deliberately does nothing.
3. Check the log exists at all. If it does not, the DLL was never loaded:
   confirm it is 64-bit and not blocked by Windows (Properties → Unblock).

## "could not load amd_fidelityfx_loader_dx12.dll"

The AMD binaries are missing. Run `tools/fetch_fidelityfx.py` and put all three
DLLs beside `dxgi.dll` (or in a `fidelityfx` subfolder). All three are needed:
loader, upscaler, frame generation.

## "FSR 4 is not available on this GPU"

FSR 4 needs an RDNA 4 Radeon (RX 9000 series) and a driver that ships the FSR 4
provider. The mod asks AMD's runtime rather than guessing from the GPU name, so
if the provider is not offered, FSR 4 genuinely cannot run. Update the driver,
or use `upscaler: "auto"` to get the best available.

## "FSR upscaling has nothing to do"

BeamNG's resolution already equals the output resolution, so there is nothing to
upscale from. BeamNG has no separate render-scale setting — set BeamNG's own
resolution to the value the app shows for your quality mode.

## The picture is unchanged and the log says the scene inputs are ambiguous

The classifier could not identify the depth buffer or the velocity target with
confidence, so it declined rather than guess. Things that help:

* Set BeamNG's lighting quality to at least **Low** — below that the engine does
  not fill `#VelocityBuffer` at all and FSR cannot run.
* Turn off other graphics mods and overlays that add same-resolution render
  targets.
* Raise `logging.level` to `debug`; the log names every candidate it considered.

## Everything went back to normal mid-session

After 60 consecutive frames without an FSR result the mod resizes the swapchain
back to the render resolution and stops interfering, so you get plain BeamNG for
the rest of the session. The log records why the frames were skipped.

## Colours look wrong

Set `hdr: "off"` in `config.json`. HDR is experimental — the mod detects an HDR
swapchain colour space but has not been verified against BeamNG's tone mapping.

## The HUD is soft, or shimmers, or ghosts on generated frames

Expected, and explained in `docs/feasibility.md` §7: BeamNG composites its UI
into the same buffer as the scene and exposes no hudless colour buffer, so the
HUD goes through FSR with everything else. Use Native AA quality, or turn frame
generation off, if it bothers you.

## Frame generation makes the FPS counter meaningless

BeamNG's counter measures its own render loop; generated frames are produced
inside AMD's swapchain, which BeamNG does not know about. The counter therefore
shows *rendered* frames, not presented ones. Judge frame generation by how it
feels, and tune `frame_generation.pacing.*` if delivery is uneven.

## Removing the mod

Delete `dxgi.dll` from `Bin64` and disable `beamng-fsr.zip` in the mod manager.
Nothing else is modified. `settings/fsr/` can be deleted too.

## Collecting logs for a bug report

1. `logging.level: "debug"`, `debug.ffx_debug_checking: true`.
2. Reproduce, then quit.
3. Attach `settings/fsr/beamng-fsr.log`, `settings/fsr/config.json` and
   `settings/fsr/status.json`. The status file already contains the GPU, driver,
   renderer, capability matrix and provider list.
