// beamng-fsr — DXGI_FORMAT to FidelityFX surface-format mapping.
#pragma once

#if defined(_WIN32)

#include <dxgiformat.h>

#include <cstdint>

namespace bfsr::fsr {

/// Mirrors AMD's ffxApiGetSurfaceFormatDX12. Unmapped formats become
/// FFX_API_SURFACE_FORMAT_UNKNOWN, which the runtime rejects — better than
/// guessing a near-miss format and getting silently wrong colours.
uint32_t ToFfxSurfaceFormat(DXGI_FORMAT format);

/// True for the depth formats we accept as an FSR depth input.
bool IsDepthFormat(DXGI_FORMAT format);

/// True for two-channel float/int formats plausible as a motion-vector target.
bool IsMotionVectorCandidateFormat(DXGI_FORMAT format);

/// Human-readable name, used in logs and the resource-discovery report.
const char* FormatName(DXGI_FORMAT format);

}  // namespace bfsr::fsr

#endif  // _WIN32
