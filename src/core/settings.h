// beamng-fsr — user-facing configuration.
//
// Every field here is wired to something real. If a value cannot be honoured
// on the running system the mod reports that through the status file rather
// than silently ignoring it.
#pragma once

#include <cstdint>
#include <string>

#include "core/json.h"
#include "core/log.h"
#include "core/result.h"

namespace bfsr {

/// Which upscaling implementation the user asked for. The concrete FSR
/// provider (3.1.x vs 4.x) is selected through the FidelityFX API's version
/// override mechanism, so these are genuinely different code paths inside
/// AMD's runtime, not cosmetic labels.
enum class UpscalerSelection { kOff, kAuto, kFsr3, kFsr4 };

/// Mirrors FfxApiUpscaleQualityMode 1:1.
enum class QualityMode { kNativeAA, kQuality, kBalanced, kPerformance, kUltraPerformance };

enum class FrameGenSelection { kOff, kAuto, kFsr3, kFsr4 };

/// HDR handling. `kAuto` follows the swapchain colour space reported by DXGI.
enum class HdrMode { kAuto, kForceOff, kForceOn };

const char* ToString(UpscalerSelection value) noexcept;
const char* ToString(QualityMode value) noexcept;
const char* ToString(FrameGenSelection value) noexcept;
const char* ToString(HdrMode value) noexcept;

UpscalerSelection ParseUpscalerSelection(const std::string& text, UpscalerSelection fallback);
QualityMode ParseQualityMode(const std::string& text, QualityMode fallback);
FrameGenSelection ParseFrameGenSelection(const std::string& text, FrameGenSelection fallback);
HdrMode ParseHdrMode(const std::string& text, HdrMode fallback);

struct SharpeningSettings {
    bool enabled = false;
    /// Passed straight to ffxDispatchDescUpscale::sharpness. [0, 1].
    float strength = 0.5f;
};

struct FrameGenerationSettings {
    FrameGenSelection selection = FrameGenSelection::kOff;
    /// -> FfxFrameGenerationConfig::allowAsyncWorkloads
    bool async_compute = true;
    /// -> FfxFrameGenerationConfig::onlyPresentGenerated (diagnostic only)
    bool only_present_generated = false;
    /// -> FfxApiSwapchainFramePacingTuning
    float pacing_safety_margin_ms = 0.1f;
    float pacing_variance_factor = 0.1f;
    bool pacing_allow_hybrid_spin = false;
    uint32_t pacing_hybrid_spin_time = 2;
    bool pacing_wait_for_single_object_on_fence = false;
};

/// Properties of BeamNG's depth buffer. These cannot be probed from outside
/// the engine, so they are configuration with documented defaults rather than
/// guesses dressed up as detection.
struct DepthSettings {
    bool inverted = false;
    bool infinite_far_plane = false;
};

/// Tuning keys forwarded verbatim to
/// FFX_API_CONFIGURE_DESC_TYPE_UPSCALE_KEYVALUE. Defaults match AMD's.
struct UpscalerTuning {
    bool enabled = false;
    float velocity_factor = 1.0f;
    float reactiveness_scale = 1.0f;
    float shading_change_scale = 1.0f;
    float accumulation_added_per_frame = 0.333f;
    float min_disocclusion_accumulation = -0.333f;
};

struct DebugSettings {
    bool overlay = false;                 ///< Publish live stats into the status file.
    bool upscaler_debug_view = false;     ///< FFX_UPSCALE_FLAG_DRAW_DEBUG_VIEW
    bool fg_tear_lines = false;           ///< FFX_FRAMEGENERATION_FLAG_DRAW_DEBUG_TEAR_LINES
    bool fg_reset_indicators = false;     ///< FFX_FRAMEGENERATION_FLAG_DRAW_DEBUG_RESET_INDICATORS
    bool fg_pacing_lines = false;         ///< FFX_FRAMEGENERATION_FLAG_DRAW_DEBUG_PACING_LINES
    bool fg_debug_view = false;           ///< FFX_FRAMEGENERATION_FLAG_DRAW_DEBUG_VIEW
    bool ffx_debug_checking = false;      ///< FFX_*_ENABLE_DEBUG_CHECKING on both contexts
};

struct LoggingSettings {
    LogLevel level = LogLevel::kInfo;
    bool mirror_to_debugger = false;
    /// Verbosity handed to ffxConfigure(GLOBALDEBUG); derived from `level`
    /// unless overridden.
    bool forward_ffx_messages = true;
};

/// Hints used by the scene-input discovery pass. See
/// docs/architecture.md#scene-input-acquisition — this is the part of the
/// integration that BeamNG does not officially expose, and it is the only
/// heuristic component in the project.
struct SceneInputSettings {
    /// Master switch: with discovery off the upscaler refuses to run rather
    /// than upscaling without depth/motion vectors.
    bool enable_discovery = true;
    /// DXGI_FORMAT values BeamNG's velocity target may use, most likely first.
    /// Empty means "use the built-in list".
    std::string velocity_format_override;
    std::string depth_format_override;
    /// Motion vectors in BeamNG's #VelocityBuffer are UV-space; set false if a
    /// future engine build switches to pixel-space vectors.
    bool motion_vectors_are_uv_space = true;
};

struct Settings {
    bool enabled = true;
    UpscalerSelection upscaler = UpscalerSelection::kAuto;
    QualityMode quality = QualityMode::kQuality;
    SharpeningSettings sharpening;
    FrameGenerationSettings frame_generation;
    HdrMode hdr = HdrMode::kAuto;
    DepthSettings depth;
    UpscalerTuning tuning;
    DebugSettings debug;
    LoggingSettings logging;
    SceneInputSettings scene_inputs;

    /// Output (presentation) resolution. 0 means "use the size the game asked
    /// the swapchain for", i.e. no upscaling ratio applied by us.
    uint32_t output_width = 0;
    uint32_t output_height = 0;

    /// FfxDispatchDescUpscale::viewSpaceToMetersFactor. BeamNG's world unit is
    /// one metre, so 1.0 is correct; exposed because it is cheap to be wrong.
    float view_space_to_meters = 1.0f;

    /// Parses a settings document. Unknown keys are ignored, malformed or
    /// out-of-range values are clamped and reported through `warnings`.
    static Settings FromJson(const json::Value& root, std::string* warnings);
    json::Value ToJson() const;

    /// Clamps every numeric field into its valid range, appending a line to
    /// `warnings` for each adjustment. Called by FromJson; exposed for tests.
    void Validate(std::string* warnings);
};

/// Loads settings from `path`. A missing or malformed file yields defaults
/// plus a populated `warnings` string — never a failure that stops the mod.
Settings LoadSettingsOrDefaults(const std::string& path, std::string* warnings);

}  // namespace bfsr
