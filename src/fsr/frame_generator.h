// beamng-fsr — frame-generation abstraction.
//
//   IFrameGenerator
//     |- FfxFrameGenerator      (FSR 3.x FG and FSR 4.x FG, version-selected)
//     `- DisabledFrameGenerator
//
// Frame generation is a separate subsystem from upscaling on purpose: AMD
// ships them as separate effects with separate providers, they can be
// version-mismatched, and either can fail without the other.
//
// The DX12 path needs a *replacement swapchain*. AMD's frame-generation
// swapchain owns presentation, paces real and generated frames, and calls back
// into the frame-generation context to produce the interpolated image. That is
// why this class both wraps the swapchain and drives the effect.
#pragma once

#include <memory>
#include <string>

#include "core/result.h"
#include "core/settings.h"
#include "fsr/frame_context.h"
#include "fsr/provider.h"

#if defined(_WIN32)
#include <dxgi1_5.h>
struct ID3D12CommandQueue;
struct ID3D12Device;
#endif

namespace bfsr::fsr {

class Runtime;

struct FrameGeneratorDescription {
    bool active = false;
    bool swapchain_wrapped = false;
    Generation generation = Generation::kUnknown;
    std::string provider_name;
    std::string swapchain_provider_name;
    uint64_t gpu_memory_bytes = 0;
};

class IFrameGenerator {
public:
    virtual ~IFrameGenerator() = default;

    virtual bool active() const = 0;
    virtual FrameGeneratorDescription Describe() const = 0;

#if defined(_WIN32)
    /// Records the per-frame "prepare" work (dilated depth + motion vectors)
    /// and pushes the current configuration. Called once per *rendered* frame,
    /// before Present.
    virtual Status PrepareFrame(const FrameContext& frame) = 0;

    /// Enables/disables generation without destroying the context, so toggling
    /// in-game does not cost a resolution-change-sized hitch.
    virtual void SetGenerationEnabled(bool enabled) = 0;
#endif
};

class DisabledFrameGenerator final : public IFrameGenerator {
public:
    explicit DisabledFrameGenerator(std::string reason = {}) : reason_(std::move(reason)) {}

    bool active() const override { return false; }
    FrameGeneratorDescription Describe() const override {
        FrameGeneratorDescription description;
        description.provider_name = reason_.empty() ? "disabled" : reason_;
        return description;
    }
#if defined(_WIN32)
    Status PrepareFrame(const FrameContext&) override { return Status::Ok(); }
    void SetGenerationEnabled(bool) override {}
#endif

private:
    std::string reason_;
};

#if defined(_WIN32)

struct FrameGeneratorCreateInfo {
    ID3D12Device* device = nullptr;
    ID3D12CommandQueue* present_queue = nullptr;
    /// In/out: the game's swapchain. On success it is replaced by AMD's
    /// frame-generation swapchain and the original is released by the runtime.
    IDXGISwapChain4** swapchain = nullptr;

    Extent display_size;
    Extent max_render_size;
    uint32_t back_buffer_ffx_format = 0;

    ProviderRequest request = ProviderRequest::kAuto;
    bool hdr = false;
    bool depth_inverted = false;
    bool depth_infinite = false;
    bool async_workloads = true;
    bool debug_checking = false;
    bool motion_vectors_include_jitter = false;
    bool display_resolution_motion_vectors = false;
};

/// Creates the frame-generation swapchain and effect context. Any failure
/// leaves the caller's swapchain untouched so the game keeps presenting
/// normally.
Result<std::unique_ptr<IFrameGenerator>> CreateFfxFrameGenerator(
    Runtime& runtime, const FrameGeneratorCreateInfo& info, const Settings& settings);

#endif  // _WIN32

}  // namespace bfsr::fsr
