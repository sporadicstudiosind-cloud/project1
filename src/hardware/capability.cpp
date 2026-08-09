#include "hardware/capability.h"

namespace bfsr::hw {
namespace {

bool HasGeneration(const std::vector<fsr::ProviderInfo>& providers, fsr::Generation generation) {
    for (const fsr::ProviderInfo& provider : providers) {
        if (provider.generation == generation) return true;
    }
    return false;
}

std::string NameOf(const std::vector<fsr::ProviderInfo>& providers, fsr::Generation generation) {
    for (const fsr::ProviderInfo& provider : providers) {
        if (provider.generation == generation) return provider.version_name;
    }
    return {};
}

FeatureSupport Supported(std::string reason) {
    return FeatureSupport{SupportLevel::kSupported, std::move(reason)};
}
FeatureSupport Experimental(std::string reason) {
    return FeatureSupport{SupportLevel::kExperimental, std::move(reason)};
}
FeatureSupport Unsupported(std::string reason) {
    return FeatureSupport{SupportLevel::kUnsupported, std::move(reason)};
}

FeatureSupport EvaluateRenderer(const GpuInfo& gpu, const RendererInfo& renderer) {
    if (!renderer.d3d12) {
        return Unsupported(
            "BeamNG is not running on Direct3D 12. FSR 3.1 and FSR 4 are DirectX 12 and Vulkan "
            "technologies and AMD's FidelityFX API ships a DX12 backend only, so the DX11 "
            "renderer cannot be used. Launch BeamNG with -gfx d3d12 (the default since 0.39).");
    }
    if (gpu.software_adapter || gpu.vendor == Vendor::kMicrosoft) {
        return Unsupported(
            "the active adapter is a software renderer (WARP / Basic Render Driver); FSR needs a "
            "hardware GPU");
    }
    if (renderer.feature_level < kMinFeatureLevel) {
        return Unsupported("the D3D12 device reports a feature level below 11_0");
    }
    if (renderer.shader_model < kMinShaderModel) {
        return Unsupported("the D3D12 device does not support Shader Model 6.0");
    }
    if (!renderer.wave_ops) {
        return Unsupported(
            "the D3D12 device does not report wave-operation support, which FSR's compute passes "
            "require");
    }
    return Supported("Direct3D 12 device meets the FSR requirements");
}

}  // namespace

const char* ToString(SupportLevel level) noexcept {
    switch (level) {
        case SupportLevel::kSupported: return "supported";
        case SupportLevel::kExperimental: return "experimental";
        case SupportLevel::kUnsupported: return "unsupported";
    }
    return "unsupported";
}

CapabilityMatrix BuildCapabilityMatrix(
    const GpuInfo& gpu, const RendererInfo& renderer,
    const std::vector<fsr::ProviderInfo>& upscale_providers,
    const std::vector<fsr::ProviderInfo>& frame_generation_providers) {
    CapabilityMatrix matrix;
    matrix.upscale_providers = upscale_providers;
    matrix.frame_generation_providers = frame_generation_providers;
    matrix.renderer = EvaluateRenderer(gpu, renderer);

    if (!matrix.renderer.usable()) {
        const std::string& reason = matrix.renderer.reason;
        matrix.upscaling_fsr3 = Unsupported(reason);
        matrix.upscaling_fsr4 = Unsupported(reason);
        matrix.frame_generation_fsr3 = Unsupported(reason);
        matrix.frame_generation_fsr4 = Unsupported(reason);
        matrix.hdr = Unsupported(reason);
        return matrix;
    }

    // ---- FSR 3.1.x upscaling -------------------------------------------
    // Cross-vendor: it is a plain compute-shader implementation and AMD ships
    // it for any DX12 device that clears the feature bar.
    if (HasGeneration(upscale_providers, fsr::Generation::kFsr3)) {
        matrix.upscaling_fsr3 =
            Supported("FSR " + NameOf(upscale_providers, fsr::Generation::kFsr3) +
                      " upscaling is available on this device");
    } else if (upscale_providers.empty()) {
        matrix.upscaling_fsr3 = Unsupported(
            "the FidelityFX runtime reported no upscaling providers; check that "
            "amd_fidelityfx_upscaler_dx12.dll sits next to amd_fidelityfx_loader_dx12.dll");
    } else {
        matrix.upscaling_fsr3 =
            Unsupported("the installed FidelityFX runtime does not offer an FSR 3.x upscaler");
    }

    // ---- FSR 4.x upscaling ---------------------------------------------
    // ML upscaler; AMD documents it as requiring RDNA 4 (Radeon RX 9000
    // series) hardware acceleration, and the loader falls back to FSR 3.1
    // elsewhere. Provider presence is the real gate.
    if (HasGeneration(upscale_providers, fsr::Generation::kFsr4)) {
        matrix.upscaling_fsr4 =
            Supported("FSR " + NameOf(upscale_providers, fsr::Generation::kFsr4) +
                      " (machine-learning upscaler) is available on this device");
    } else if (gpu.vendor == Vendor::kAmd) {
        matrix.upscaling_fsr4 = Unsupported(
            "FSR 4 needs an RDNA 4 Radeon (RX 9000 series) and a driver that ships the FSR 4 "
            "provider; this Radeon reports no FSR 4 provider");
    } else {
        matrix.upscaling_fsr4 = Unsupported(
            std::string("FSR 4 is hardware-accelerated on RDNA 4 Radeon GPUs and is not offered "
                        "on this ") +
            ToString(gpu.vendor) + " adapter");
    }

    // ---- Frame generation ----------------------------------------------
    // The frame-generation swapchain is a DX12 component; AMD validates it on
    // Radeon. It does run elsewhere, so cross-vendor is Experimental rather
    // than Unsupported.
    const bool amd = gpu.vendor == Vendor::kAmd;
    if (HasGeneration(frame_generation_providers, fsr::Generation::kFsr3)) {
        const std::string name = NameOf(frame_generation_providers, fsr::Generation::kFsr3);
        matrix.frame_generation_fsr3 =
            amd ? Supported("FSR " + name + " frame generation is available")
                : Experimental("FSR " + name +
                               " frame generation runs on this non-Radeon adapter but AMD "
                               "validates it on Radeon; pacing and latency may differ");
    } else {
        matrix.frame_generation_fsr3 = Unsupported(
            "the FidelityFX runtime reported no FSR 3.x frame-generation provider; check that "
            "amd_fidelityfx_framegeneration_dx12.dll is installed");
    }

    if (HasGeneration(frame_generation_providers, fsr::Generation::kFsr4)) {
        matrix.frame_generation_fsr4 =
            Supported("FSR " + NameOf(frame_generation_providers, fsr::Generation::kFsr4) +
                      " (machine-learning frame generation) is available");
    } else if (amd) {
        matrix.frame_generation_fsr4 = Unsupported(
            "FSR 4 frame generation needs an RDNA 4 Radeon and a driver that ships the provider");
    } else {
        matrix.frame_generation_fsr4 = Unsupported(
            "FSR 4 frame generation is an RDNA 4 feature and is not offered on this adapter");
    }

    // ---- HDR -------------------------------------------------------------
    if (!renderer.hdr_output) {
        matrix.hdr = Unsupported(
            "the swapchain is not in an HDR colour space, so the FSR pipeline runs in SDR");
    } else {
        matrix.hdr = Experimental(
            "the swapchain reports an HDR colour space; FSR will be told the input is HDR. This "
            "path is untested against BeamNG's tone mapping - if colours look wrong, set "
            "hdr: \"off\" in the configuration");
    }

    return matrix;
}

AutoDecision DecideAuto(const CapabilityMatrix& matrix, bool user_wants_upscaling,
                        bool user_wants_frame_generation) {
    AutoDecision decision;

    if (!matrix.renderer.usable()) {
        decision.explanation = matrix.renderer.reason;
        return decision;
    }

    if (user_wants_upscaling) {
        if (matrix.upscaling_fsr4.level == SupportLevel::kSupported) {
            decision.enable_upscaling = true;
            decision.upscaler_request = fsr::ProviderRequest::kFsr4;
            decision.explanation = "upscaling: FSR 4 (highest-quality provider on this GPU)";
        } else if (matrix.upscaling_fsr3.usable()) {
            decision.enable_upscaling = true;
            decision.upscaler_request = fsr::ProviderRequest::kFsr3;
            decision.explanation = "upscaling: FSR 3.1 (FSR 4 is not available on this GPU)";
        } else {
            decision.explanation = "upscaling: off - " + matrix.upscaling_fsr3.reason;
        }
    } else {
        decision.explanation = "upscaling: off (user setting)";
    }

    if (user_wants_frame_generation) {
        if (matrix.frame_generation_fsr4.level == SupportLevel::kSupported) {
            decision.enable_frame_generation = true;
            decision.frame_generation_request = fsr::ProviderRequest::kFsr4;
            decision.explanation += "; frame generation: FSR 4";
        } else if (matrix.frame_generation_fsr3.usable()) {
            decision.enable_frame_generation = true;
            decision.frame_generation_request = fsr::ProviderRequest::kFsr3;
            decision.explanation +=
                matrix.frame_generation_fsr3.level == SupportLevel::kExperimental
                    ? "; frame generation: FSR 3 (experimental on this vendor)"
                    : "; frame generation: FSR 3";
        } else {
            decision.explanation += "; frame generation: off - " + matrix.frame_generation_fsr3.reason;
        }
    } else {
        decision.explanation += "; frame generation: off (user setting)";
    }

    return decision;
}

}  // namespace bfsr::hw
