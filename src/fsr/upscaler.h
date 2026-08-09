// beamng-fsr — upscaler abstraction.
//
//   IUpscaler
//     |- FfxUpscaler      (FSR 3.1.x and FSR 4.x, selected by version override)
//     `- DisabledUpscaler (passes the frame through untouched)
//
// Adding a future technique means adding one implementation; nothing outside
// this interface knows which one is live.
#pragma once

#include <memory>
#include <string>

#include "core/result.h"
#include "core/settings.h"
#include "fsr/frame_context.h"
#include "fsr/provider.h"

namespace bfsr::fsr {

class Runtime;

/// What an upscaler reports about itself for the status file and debug overlay.
struct UpscalerDescription {
    bool active = false;
    Generation generation = Generation::kUnknown;
    std::string provider_name;
    Extent render_size;
    Extent upscale_size;
    uint64_t gpu_memory_bytes = 0;
};

class IUpscaler {
public:
    virtual ~IUpscaler() = default;

    /// True when this implementation changes the image at all.
    virtual bool active() const = 0;
    virtual UpscalerDescription Describe() const = 0;

#if defined(_WIN32)
    /// Records the upscaling work into `frame.command_list`. Must not stall the
    /// CPU on the GPU and must not read back.
    virtual Status Dispatch(const FrameContext& frame) = 0;
#endif

    /// The jitter sequence length for the current render/display sizes, so the
    /// caller can drive the jitter phase. Returns 0 when not applicable.
    virtual int32_t JitterPhaseCount() const { return 0; }
};

/// Never touches the frame. Used when the user selects "off", and as the
/// fallback whenever a real upscaler refuses to initialise.
class DisabledUpscaler final : public IUpscaler {
public:
    explicit DisabledUpscaler(std::string reason = {}) : reason_(std::move(reason)) {}

    bool active() const override { return false; }
    UpscalerDescription Describe() const override {
        UpscalerDescription description;
        description.active = false;
        description.provider_name = reason_.empty() ? "disabled" : reason_;
        return description;
    }
#if defined(_WIN32)
    Status Dispatch(const FrameContext&) override { return Status::Ok(); }
#endif

private:
    std::string reason_;
};

#if defined(_WIN32)

struct UpscalerCreateInfo {
    void* device = nullptr;  ///< ID3D12Device*
    Extent max_render_size;
    Extent max_upscale_size;
    ProviderRequest request = ProviderRequest::kAuto;
    bool hdr = false;
    bool depth_inverted = false;
    bool depth_infinite = false;
    bool auto_exposure = true;
    bool debug_checking = false;
    bool debug_visualisation = false;
    /// Motion vectors carry the jitter pattern (they were rendered with the
    /// jittered projection and not de-jittered). Only meaningful when the
    /// renderer actually jitters.
    bool motion_vectors_include_jitter = false;
    /// Motion vectors are at display rather than render resolution.
    bool display_resolution_motion_vectors = false;
    UpscalerTuning tuning;
};

/// Creates the real FSR upscaler. On failure the caller is expected to fall
/// back to DisabledUpscaler and surface `error` to the user.
Result<std::unique_ptr<IUpscaler>> CreateFfxUpscaler(Runtime& runtime,
                                                     const UpscalerCreateInfo& info,
                                                     const Settings& settings);

#endif  // _WIN32

}  // namespace bfsr::fsr
