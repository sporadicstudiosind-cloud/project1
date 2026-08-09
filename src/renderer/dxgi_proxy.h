// beamng-fsr — swapchain interception.
//
// WHY A PROXY SWAPCHAIN
// ---------------------
// FSR upscaling only buys performance if the 3D scene is rendered at a lower
// resolution than the image that reaches the display. BeamNG has no internal
// render-scale control, so the only resolution it can be made to render at is
// the one its swapchain was created with.
//
// The proxy therefore splits the two: the game keeps rendering into buffers
// the size it asked for (the render resolution), while the real swapchain is
// created at the output resolution. On Present the mod runs FSR from one into
// the other. Everything else on IDXGISwapChain4 is forwarded unchanged.
#pragma once

#include <windows.h>

#include <dxgi1_6.h>

namespace bfsr::renderer {

/// Wraps a freshly created factory so swapchain creation can be intercepted.
/// Returns `creation_result` unchanged; the wrapping is best-effort and a
/// failure to install leaves the game running on stock DXGI.
HRESULT WrapFactoryIfPossible(HRESULT creation_result, REFIID riid, void** factory);

/// Installs the factory vtable hooks. Idempotent.
void InstallFactoryHooks(IDXGIFactory* factory);

}  // namespace bfsr::renderer
