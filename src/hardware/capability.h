// beamng-fsr — capability matrix.
//
// The authoritative answer to "can this machine run FSR 4?" is whether AMD's
// loader reports an FSR 4 provider for the actual ID3D12Device: the runtime
// knows about hardware and driver requirements we do not. This module adds the
// two things a provider list cannot give a user:
//
//   * a *reason* when something is missing ("FSR 4 needs an RDNA 4 Radeon"),
//   * a distinction between Supported and Experimental, so combinations that
//     work but are not what AMD validates are labelled honestly.
//
// It is deliberately pure: feed it a GpuInfo, a RendererInfo and the provider
// lists, and it produces the matrix. That makes every rule testable.
#pragma once

#include <string>
#include <vector>

#include "fsr/provider.h"
#include "hardware/gpu_info.h"

namespace bfsr::hw {

enum class SupportLevel { kSupported, kExperimental, kUnsupported };

const char* ToString(SupportLevel level) noexcept;

struct FeatureSupport {
    SupportLevel level = SupportLevel::kUnsupported;
    /// One sentence, written for the person reading the in-game UI.
    std::string reason;

    bool usable() const { return level != SupportLevel::kUnsupported; }
};

struct CapabilityMatrix {
    /// Whether the mod can do anything at all on this renderer.
    FeatureSupport renderer;

    FeatureSupport upscaling_fsr3;
    FeatureSupport upscaling_fsr4;
    FeatureSupport frame_generation_fsr3;
    FeatureSupport frame_generation_fsr4;

    /// HDR passthrough for the FSR pipeline.
    FeatureSupport hdr;

    /// Populated from the FidelityFX runtime.
    std::vector<fsr::ProviderInfo> upscale_providers;
    std::vector<fsr::ProviderInfo> frame_generation_providers;

    bool AnyUpscalingUsable() const {
        return upscaling_fsr3.usable() || upscaling_fsr4.usable();
    }
    bool AnyFrameGenerationUsable() const {
        return frame_generation_fsr3.usable() || frame_generation_fsr4.usable();
    }
};

/// Minimum Direct3D feature level and shader model FSR needs. BeamNG's own
/// D3D12 renderer already requires Shader Model 6.0 and wave operations, so a
/// machine that runs BeamNG on D3D12 clears this bar by construction; we check
/// anyway because "already true" is not the same as "assumed".
inline constexpr uint32_t kMinFeatureLevel = 0xb000;  // D3D_FEATURE_LEVEL_11_0
inline constexpr uint32_t kMinShaderModel = 0x60;     // D3D_SHADER_MODEL_6_0

CapabilityMatrix BuildCapabilityMatrix(
    const GpuInfo& gpu, const RendererInfo& renderer,
    const std::vector<fsr::ProviderInfo>& upscale_providers,
    const std::vector<fsr::ProviderInfo>& frame_generation_providers);

/// Given the matrix and what the user asked for, what should actually run.
/// This is the "Auto" mode brain; it never picks something the matrix says is
/// unsupported.
struct AutoDecision {
    fsr::ProviderRequest upscaler_request = fsr::ProviderRequest::kAuto;
    bool enable_upscaling = false;
    fsr::ProviderRequest frame_generation_request = fsr::ProviderRequest::kAuto;
    bool enable_frame_generation = false;
    std::string explanation;
};

AutoDecision DecideAuto(const CapabilityMatrix& matrix, bool user_wants_upscaling,
                        bool user_wants_frame_generation);

}  // namespace bfsr::hw
