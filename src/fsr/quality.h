// beamng-fsr — quality-mode arithmetic.
//
// At runtime the authoritative values come from the FidelityFX runtime itself
// (ffxQuery GETRENDERRESOLUTIONFROMQUALITYMODE / GETJITTERPHASECOUNT /
// GETJITTEROFFSET) so that a provider is free to disagree. These local
// implementations exist for the *advisory* path — telling the user which
// BeamNG resolution to select before any FidelityFX context exists — and are
// kept numerically identical to the published FSR algorithms so the advice
// matches what the runtime will later do.
#pragma once

#include <cstdint>

#include "core/settings.h"
#include "fsr/ffx_api_abi.h"

namespace bfsr::fsr {

struct Extent {
    uint32_t width = 0;
    uint32_t height = 0;

    bool operator==(const Extent& other) const {
        return width == other.width && height == other.height;
    }
    bool valid() const { return width > 0 && height > 0; }
};

/// Maps our settings enum onto FfxApiUpscaleQualityMode.
uint32_t ToFfxQualityMode(QualityMode mode);
QualityMode FromFfxQualityMode(uint32_t mode);

/// Per-dimension upscaling ratio: 1.0 / 1.5 / 1.7 / 2.0 / 3.0.
float UpscaleRatio(QualityMode mode);

/// Render resolution for a display resolution, using FSR's truncating divide.
Extent RenderResolutionFor(QualityMode mode, Extent display);

/// Jitter sequence length: 8 * (displayWidth / renderWidth)^2, truncated.
/// Returns 0 for a degenerate render width rather than dividing by zero.
int32_t JitterPhaseCount(uint32_t render_width, uint32_t display_width);

/// Radical-inverse (van der Corput) term of the Halton sequence.
float Halton(int32_t index, int32_t base);

/// FSR's jitter offset for a frame: halton((index % phase_count) + 1, {2,3})
/// biased into [-0.5, 0.5]. `index` may be any non-negative frame counter.
void JitterOffset(int32_t index, int32_t phase_count, float* out_x, float* out_y);

/// Given the quality mode the user picked and their display size, the
/// resolution BeamNG's window must be set to. Because BeamNG has no internal
/// render-scale control (see docs/feasibility.md), the game's own resolution
/// *is* the render resolution.
Extent RecommendedGameResolution(QualityMode mode, Extent display);

}  // namespace bfsr::fsr
