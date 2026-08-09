// beamng-fsr — real FSR frame generation over AMD's FidelityFX API.
#if defined(_WIN32)

#include <d3d12.h>

#include <utility>

#include "core/log.h"
#include "fsr/format_map.h"
#include "fsr/frame_generator.h"
#include "fsr/runtime.h"

namespace bfsr::fsr {
namespace {

ffx::Resource DescribeResource(const TrackedResource& tracked) {
    ffx::Resource resource{};
    resource.resource = tracked.resource;
    resource.state = tracked.ffx_state;
    if (tracked.resource == nullptr) return resource;

    const D3D12_RESOURCE_DESC desc = tracked.resource->GetDesc();
    resource.description.type = ffx::kResourceTypeTexture2D;
    resource.description.format = ToFfxSurfaceFormat(desc.Format);
    resource.description.width = static_cast<uint32_t>(desc.Width);
    resource.description.height = static_cast<uint32_t>(desc.Height);
    resource.description.depth = static_cast<uint32_t>(desc.DepthOrArraySize);
    resource.description.mipCount = static_cast<uint32_t>(desc.MipLevels);
    resource.description.usage =
        IsDepthFormat(desc.Format) ? ffx::kUsageDepthTarget : ffx::kUsageReadOnly;
    if ((desc.Flags & D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS) != 0) {
        resource.description.usage |= ffx::kUsageUav;
    }
    return resource;
}

class FfxFrameGenerator final : public IFrameGenerator {
public:
    FfxFrameGenerator(Runtime& runtime, ProviderInfo provider, Extent display_size)
        : runtime_(runtime), provider_(std::move(provider)), display_size_(display_size) {}

    ~FfxFrameGenerator() override {
        // Order matters: tell the effect to stop generating and detach it from
        // the swapchain before either context goes away, otherwise the
        // swapchain can call back into a destroyed context mid-present.
        if (fg_context_ != nullptr) {
            ffx::ConfigureDescFrameGeneration teardown{};
            teardown.header.type = ffx::kConfigureDescTypeFrameGeneration;
            teardown.frameGenerationEnabled = false;
            teardown.swapChain = swapchain_;
            teardown.presentCallback = nullptr;
            teardown.frameGenerationCallback = nullptr;
            teardown.frameID = frame_id_;
            runtime_.Configure(&fg_context_, &teardown.header);
            runtime_.DestroyContext(&fg_context_);
        }
        if (swapchain_context_ != nullptr) {
            // Drain anything the pacing thread still owns before tearing down.
            ffx::DispatchDescFrameGenerationSwapChainWaitForPresentsDX12 wait{};
            wait.header.type = ffx::kDispatchDescTypeFgSwapChainWaitForPresentsDx12;
            runtime_.Dispatch(&swapchain_context_, &wait.header);
            runtime_.DestroyContext(&swapchain_context_);
        }
    }

    ffx::Context* fg_context_slot() { return &fg_context_; }
    ffx::Context* swapchain_context_slot() { return &swapchain_context_; }
    void set_swapchain(IDXGISwapChain4* swapchain) { swapchain_ = swapchain; }
    void set_swapchain_provider_name(std::string name) {
        swapchain_provider_name_ = std::move(name);
    }
    void set_gpu_memory_bytes(uint64_t bytes) { gpu_memory_bytes_ = bytes; }
    void set_settings(const Settings& settings) { settings_ = settings; }

    bool active() const override { return fg_context_ != nullptr && generation_enabled_; }

    FrameGeneratorDescription Describe() const override {
        FrameGeneratorDescription description;
        description.active = active();
        description.swapchain_wrapped = swapchain_context_ != nullptr;
        description.generation = provider_.generation;
        description.provider_name = provider_.version_name;
        description.swapchain_provider_name = swapchain_provider_name_;
        description.gpu_memory_bytes = gpu_memory_bytes_;
        return description;
    }

    void SetGenerationEnabled(bool enabled) override { generation_enabled_ = enabled; }

    Status PrepareFrame(const FrameContext& frame) override {
        if (fg_context_ == nullptr) {
            return Status::Fail(ErrorCode::kNotInitialised, "frame-generation context missing");
        }

        // The frame identifier must advance by exactly one per frame; any other
        // delta resets AMD's internal history. We own the counter rather than
        // trusting the caller's.
        ++frame_id_;

        const bool inputs_ok = frame.availability.SufficientForFrameGeneration();
        const bool want_generation = generation_enabled_ && inputs_ok;
        if (generation_enabled_ && !inputs_ok && !warned_about_inputs_) {
            warned_about_inputs_ = true;
            BFSR_ERROR(
                "frame generation requested but depth and/or motion vectors are unavailable; "
                "generation stays off (interpolating without them would produce warped frames)");
        }

        uint32_t flags = 0;
        if (settings_.debug.fg_tear_lines) flags |= ffx::kFgFlagDrawDebugTearLines;
        if (settings_.debug.fg_reset_indicators) flags |= ffx::kFgFlagDrawDebugResetIndicators;
        if (settings_.debug.fg_pacing_lines) flags |= ffx::kFgFlagDrawDebugPacingLines;
        if (settings_.debug.fg_debug_view) flags |= ffx::kFgFlagDrawDebugView;
        if (swapchain_context_ == nullptr) flags |= ffx::kFgFlagNoSwapchainContextNotify;

        ffx::ConfigureDescFrameGeneration config{};
        config.header.type = ffx::kConfigureDescTypeFrameGeneration;
        config.swapChain = swapchain_;
        config.frameGenerationEnabled = want_generation;
        config.allowAsyncWorkloads = settings_.frame_generation.async_compute;
        config.onlyPresentGenerated = settings_.frame_generation.only_present_generated;
        config.flags = flags;
        config.frameID = frame_id_;
        config.generationRect.left = 0;
        config.generationRect.top = 0;
        config.generationRect.width = static_cast<int32_t>(frame.upscale_size.width);
        config.generationRect.height = static_cast<int32_t>(frame.upscale_size.height);
        if (frame.availability.hudless_color) {
            config.HUDLessColor = DescribeResource(frame.hudless_color);
        }
        // Forward the swapchain's generation request straight to the effect,
        // which is the callback shape AMD's own integration uses.
        config.frameGenerationCallback = [](ffx::DispatchDescFrameGeneration* params,
                                            void* user) -> uint32_t {
            auto* self = static_cast<FfxFrameGenerator*>(user);
            return self->runtime_.Dispatch(&self->fg_context_, &params->header);
        };
        config.frameGenerationCallbackUserContext = this;

        const uint32_t configure_code = runtime_.Configure(&fg_context_, &config.header);
        if (configure_code != ffx::kReturnOk) {
            return Status::Fail(ErrorCode::kSdkRejected,
                                std::string("frame-generation configure failed: ") +
                                    ffx::ReturnCodeToString(configure_code));
        }

        if (!want_generation) return Status::Ok();

        ffx::DispatchDescFrameGenerationPrepareV2 prepare{};
        prepare.header.type = ffx::kDispatchDescTypeFrameGenerationPrepareV2;
        prepare.frameID = frame_id_;
        prepare.flags = flags;
        prepare.commandList = frame.command_list;
        prepare.renderSize.width = frame.render_size.width;
        prepare.renderSize.height = frame.render_size.height;
        prepare.jitterOffset.x = -frame.jitter_x;
        prepare.jitterOffset.y = -frame.jitter_y;
        prepare.motionVectorScale.x = frame.motion_vector_scale_x;
        prepare.motionVectorScale.y = frame.motion_vector_scale_y;
        prepare.frameTimeDelta = frame.frame_time_delta_ms;
        prepare.reset = frame.reset_history || frame.camera.discontinuity;
        prepare.cameraNear = frame.camera.near_plane;
        prepare.cameraFar = frame.camera.far_plane;
        prepare.cameraFovAngleVertical = frame.camera.fov_vertical_radians;
        prepare.viewSpaceToMetersFactor = settings_.view_space_to_meters;
        prepare.depth = DescribeResource(frame.depth);
        prepare.motionVectors = DescribeResource(frame.motion_vectors);
        for (int i = 0; i < 3; ++i) {
            prepare.cameraPosition[i] = frame.camera.position[i];
            prepare.cameraUp[i] = frame.camera.up[i];
            prepare.cameraRight[i] = frame.camera.right[i];
            prepare.cameraForward[i] = frame.camera.forward[i];
        }

        const uint32_t code = runtime_.Dispatch(&fg_context_, &prepare.header);
        if (code != ffx::kReturnOk) {
            return Status::Fail(ErrorCode::kSdkRejected,
                                std::string("frame-generation prepare failed: ") +
                                    ffx::ReturnCodeToString(code));
        }
        return Status::Ok();
    }

private:
    Runtime& runtime_;
    ffx::Context fg_context_ = nullptr;
    ffx::Context swapchain_context_ = nullptr;
    IDXGISwapChain4* swapchain_ = nullptr;
    ProviderInfo provider_;
    std::string swapchain_provider_name_;
    Extent display_size_;
    Settings settings_;
    uint64_t frame_id_ = 0;
    uint64_t gpu_memory_bytes_ = 0;
    bool generation_enabled_ = true;
    bool warned_about_inputs_ = false;
};

/// Wraps the game's swapchain with AMD's frame-generation swapchain.
Status WrapSwapChain(Runtime& runtime, FfxFrameGenerator& generator,
                     const FrameGeneratorCreateInfo& info, const Settings& settings) {
    ffx::CreateContextDescFrameGenerationSwapChainWrapDX12 wrap{};
    wrap.header.type = ffx::kCreateContextDescTypeFgSwapChainWrapDx12;
    wrap.swapchain = info.swapchain;
    wrap.gameQueue = info.present_queue;

    ffx::CreateContextDescFrameGenerationSwapChainVersionDX12 version{};
    version.header.type = ffx::kCreateContextDescTypeFgSwapChainVersionDx12;
    version.version = ffx::kFrameGenerationSwapChainDx12Version;
    ChainAfter(&wrap.header, &version.header);

    const uint32_t code = runtime.CreateContext(generator.swapchain_context_slot(), &wrap.header);
    if (code != ffx::kReturnOk) {
        return Status::Fail(ErrorCode::kSdkRejected,
                            std::string("could not create the frame-generation swapchain: ") +
                                ffx::ReturnCodeToString(code));
    }

    // Frame pacing controls how generated frames are spaced against real ones.
    // Getting this wrong shows up as judder even when the FPS counter looks
    // great, so it is user-tunable.
    ffx::SwapchainFramePacingTuning tuning{};
    tuning.safetyMarginInMs = settings.frame_generation.pacing_safety_margin_ms;
    tuning.varianceFactor = settings.frame_generation.pacing_variance_factor;
    tuning.allowHybridSpin = settings.frame_generation.pacing_allow_hybrid_spin;
    tuning.hybridSpinTime = settings.frame_generation.pacing_hybrid_spin_time;
    tuning.allowWaitForSingleObjectOnFence =
        settings.frame_generation.pacing_wait_for_single_object_on_fence;

    ffx::ConfigureDescFrameGenerationSwapChainKeyValueDX12 pacing{};
    pacing.header.type = ffx::kConfigureDescTypeFgSwapChainKeyValueDx12;
    pacing.key = ffx::kFgSwapChainKeyFramePacingTuning;
    pacing.ptr = &tuning;
    runtime.Configure(generator.swapchain_context_slot(), &pacing.header);

    generator.set_swapchain(*info.swapchain);
    return Status::Ok();
}

}  // namespace

Result<std::unique_ptr<IFrameGenerator>> CreateFfxFrameGenerator(
    Runtime& runtime, const FrameGeneratorCreateInfo& info, const Settings& settings) {
    if (info.device == nullptr || info.present_queue == nullptr || info.swapchain == nullptr ||
        *info.swapchain == nullptr) {
        return Error(ErrorCode::kInvalidArgument,
                     "frame generation needs a device, a present queue and a swapchain");
    }
    if (!info.display_size.valid() || !info.max_render_size.valid()) {
        return Error(ErrorCode::kInvalidArgument, "display/render sizes are not set");
    }

    Result<std::vector<ProviderInfo>> providers =
        runtime.EnumerateProviders(ffx::kCreateContextDescTypeFrameGeneration, info.device);
    if (!providers) return providers.error();

    for (const ProviderInfo& provider : providers.value()) {
        BFSR_INFO("frame-generation provider available: %s (%s)", provider.version_name.c_str(),
                  ToString(provider.generation));
    }

    const ProviderSelection selection = SelectProvider(providers.value(), info.request);
    if (!selection.found) {
        return Error(ErrorCode::kUnsupportedHardware, selection.reason);
    }
    BFSR_INFO("frame generation: %s", selection.reason.c_str());

    auto generator =
        std::make_unique<FfxFrameGenerator>(runtime, selection.provider, info.display_size);
    generator->set_settings(settings);

    // Swapchain first: the effect is configured with the swapchain pointer, so
    // it has to exist before the effect context is told about it.
    Status wrapped = WrapSwapChain(runtime, *generator, info, settings);
    if (!wrapped) return wrapped.error();

    // Report which swapchain provider we ended up on.
    ffx::QueryGetProviderVersion swapchain_version{};
    swapchain_version.header.type = ffx::kQueryDescTypeGetProviderVersion;
    if (runtime.Query(generator->swapchain_context_slot(), &swapchain_version.header) ==
            ffx::kReturnOk &&
        swapchain_version.versionName != nullptr) {
        generator->set_swapchain_provider_name(swapchain_version.versionName);
    }

    uint32_t flags = 0;
    if (info.async_workloads) flags |= ffx::kFgEnableAsyncWorkloadSupport;
    if (info.hdr) flags |= ffx::kFgEnableHighDynamicRange;
    if (info.depth_inverted) flags |= ffx::kFgEnableDepthInverted;
    if (info.depth_infinite) flags |= ffx::kFgEnableDepthInfinite;
    if (info.debug_checking) flags |= ffx::kFgEnableDebugChecking;
    if (info.motion_vectors_include_jitter) flags |= ffx::kFgEnableMotionVectorsJitterCancellation;
    if (info.display_resolution_motion_vectors) {
        flags |= ffx::kFgEnableDisplayResolutionMotionVectors;
    }

    ffx::CreateContextDescFrameGeneration create{};
    create.header.type = ffx::kCreateContextDescTypeFrameGeneration;
    create.flags = flags;
    create.displaySize.width = info.display_size.width;
    create.displaySize.height = info.display_size.height;
    create.maxRenderSize.width = info.max_render_size.width;
    create.maxRenderSize.height = info.max_render_size.height;
    create.backBufferFormat = info.back_buffer_ffx_format;

    ffx::CreateBackendDX12Desc backend{};
    backend.header.type = ffx::kCreateContextDescTypeBackendDx12;
    backend.device = info.device;

    ffx::CreateContextDescFrameGenerationVersion header_version{};
    header_version.header.type = ffx::kCreateContextDescTypeFrameGenerationVersion;
    header_version.version = ffx::kFrameGenerationVersion;

    ffx::OverrideVersion version_override{};
    version_override.header.type = ffx::kDescTypeOverrideVersion;
    version_override.versionId = selection.provider.version_id;

    ChainAfter(&create.header, &backend.header);
    ChainAfter(&create.header, &header_version.header);
    ChainAfter(&create.header, &version_override.header);

    const uint32_t code = runtime.CreateContext(generator->fg_context_slot(), &create.header);
    if (code != ffx::kReturnOk) {
        // The swapchain wrap is undone by the generator's destructor, which
        // restores normal presentation.
        return Error(ErrorCode::kSdkRejected,
                     std::string("could not create the frame-generation context (") +
                         ffx::ReturnCodeToString(code) + ") for provider " +
                         selection.provider.version_name);
    }

    ffx::EffectMemoryUsage usage{};
    ffx::QueryDescFrameGenerationGetGPUMemoryUsage memory{};
    memory.header.type = ffx::kQueryDescTypeFrameGenerationGpuMemoryUsage;
    memory.gpuMemoryUsageFrameGeneration = &usage;
    if (runtime.Query(generator->fg_context_slot(), &memory.header) == ffx::kReturnOk) {
        BFSR_INFO("frame-generation VRAM: %.1f MiB",
                  static_cast<double>(usage.totalUsageInBytes) / (1024.0 * 1024.0));
        generator->set_gpu_memory_bytes(usage.totalUsageInBytes);
    }

    return std::unique_ptr<IFrameGenerator>(std::move(generator));
}

}  // namespace bfsr::fsr

#endif  // _WIN32
