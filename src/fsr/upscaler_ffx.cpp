// beamng-fsr — the real FSR upscaler, driven through AMD's FidelityFX API.
#if defined(_WIN32)

#include <d3d12.h>

#include <utility>

#include "core/log.h"
#include "fsr/format_map.h"
#include "fsr/runtime.h"
#include "fsr/upscaler.h"

namespace bfsr::fsr {
namespace {

/// Fills an ffx::Resource from a D3D12 resource, mirroring the description
/// AMD's ffxApiGetResourceDX12 helper builds. We do it ourselves so no AMD
/// header needs to be vendored; the mapping is part of the documented ABI.
ffx::Resource DescribeResource(const TrackedResource& tracked) {
    ffx::Resource resource{};
    resource.resource = tracked.resource;
    resource.state = tracked.ffx_state;
    if (tracked.resource == nullptr) return resource;

    const D3D12_RESOURCE_DESC desc = tracked.resource->GetDesc();
    if (desc.Dimension == D3D12_RESOURCE_DIMENSION_UNKNOWN) return resource;

    resource.description.flags = ffx::kResourceFlagsNone;
    if (desc.Dimension == D3D12_RESOURCE_DIMENSION_BUFFER) {
        resource.description.type = ffx::kResourceTypeBuffer;
        resource.description.usage = ffx::kUsageUav;
        resource.description.width = static_cast<uint32_t>(desc.Width);
        resource.description.height = static_cast<uint32_t>(desc.Height);
        resource.description.format = ffx::kFormatUnknown;
        return resource;
    }

    switch (desc.Format) {
        case DXGI_FORMAT_D16_UNORM:
        case DXGI_FORMAT_D32_FLOAT:
            resource.description.usage = ffx::kUsageDepthTarget;
            break;
        case DXGI_FORMAT_D24_UNORM_S8_UINT:
        case DXGI_FORMAT_D32_FLOAT_S8X24_UINT:
            resource.description.usage = ffx::kUsageDepthTarget | ffx::kUsageStencilTarget;
            break;
        default:
            resource.description.usage = ffx::kUsageReadOnly;
            break;
    }
    if ((desc.Flags & D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS) != 0) {
        resource.description.usage |= ffx::kUsageUav;
    }
    if ((desc.Flags & D3D12_RESOURCE_FLAG_ALLOW_RENDER_TARGET) != 0) {
        resource.description.usage |= ffx::kUsageRenderTarget;
    }

    resource.description.width = static_cast<uint32_t>(desc.Width);
    resource.description.height = static_cast<uint32_t>(desc.Height);
    resource.description.depth = static_cast<uint32_t>(desc.DepthOrArraySize);
    resource.description.mipCount = static_cast<uint32_t>(desc.MipLevels);

    switch (desc.Dimension) {
        case D3D12_RESOURCE_DIMENSION_TEXTURE1D:
            resource.description.type = ffx::kResourceTypeTexture1D;
            break;
        case D3D12_RESOURCE_DIMENSION_TEXTURE3D:
            resource.description.type = ffx::kResourceTypeTexture3D;
            break;
        case D3D12_RESOURCE_DIMENSION_TEXTURE2D:
        default:
            resource.description.type = desc.DepthOrArraySize == 6 ? ffx::kResourceTypeTextureCube
                                                                   : ffx::kResourceTypeTexture2D;
            break;
    }
    resource.description.format = ToFfxSurfaceFormat(desc.Format);
    return resource;
}

class FfxUpscaler final : public IUpscaler {
public:
    FfxUpscaler(Runtime& runtime, ProviderInfo provider, Extent max_render, Extent max_upscale,
                uint32_t create_flags)
        : runtime_(runtime),
          provider_(std::move(provider)),
          max_render_(max_render),
          max_upscale_(max_upscale),
          create_flags_(create_flags) {}

    ~FfxUpscaler() override {
        if (context_ != nullptr) runtime_.DestroyContext(&context_);
    }

    ffx::Context* context_slot() { return &context_; }

    bool active() const override { return context_ != nullptr; }

    UpscalerDescription Describe() const override {
        UpscalerDescription description;
        description.active = context_ != nullptr;
        description.generation = provider_.generation;
        description.provider_name = provider_.version_name;
        description.render_size = last_render_size_;
        description.upscale_size = max_upscale_;
        description.gpu_memory_bytes = gpu_memory_bytes_;
        return description;
    }

    void set_gpu_memory_bytes(uint64_t bytes) { gpu_memory_bytes_ = bytes; }
    void set_tuning(const UpscalerTuning& tuning) { tuning_ = tuning; }
    void set_sharpening(const SharpeningSettings& sharpening) { sharpening_ = sharpening; }
    void set_debug_view(bool enabled) { debug_view_ = enabled; }
    void set_view_space_to_meters(float value) { view_space_to_meters_ = value; }

    /// Pushes the optional per-context tuning keys. Only called when the user
    /// enabled tuning, so the defaults inside the runtime stay authoritative
    /// otherwise.
    void ApplyTuning() {
        if (!tuning_.enabled || context_ == nullptr) return;
        const auto push = [this](uint64_t key, float value) {
            ffx::ConfigureDescUpscaleKeyValue desc{};
            desc.header.type = ffx::kConfigureDescTypeUpscaleKeyValue;
            desc.key = key;
            // The API documents these float values as being passed through the
            // void* slot by value-cast, matching AMD's own sample.
            float local = value;
            desc.ptr = &local;
            runtime_.Configure(&context_, &desc.header);
        };
        push(ffx::kUpscaleKeyVelocityFactor, tuning_.velocity_factor);
        push(ffx::kUpscaleKeyReactivenessScale, tuning_.reactiveness_scale);
        push(ffx::kUpscaleKeyShadingChangeScale, tuning_.shading_change_scale);
        push(ffx::kUpscaleKeyAccumulationAddedPerFrame, tuning_.accumulation_added_per_frame);
        push(ffx::kUpscaleKeyMinDisocclusionAccumulation, tuning_.min_disocclusion_accumulation);
    }

    int32_t JitterPhaseCount() const override {
        if (context_ == nullptr || last_render_size_.width == 0) return 0;
        int32_t phase_count = 0;
        ffx::QueryDescUpscaleGetJitterPhaseCount desc{};
        desc.header.type = ffx::kQueryDescTypeUpscaleGetJitterPhaseCount;
        desc.renderWidth = last_render_size_.width;
        desc.displayWidth = max_upscale_.width;
        desc.pOutPhaseCount = &phase_count;
        if (runtime_.Query(const_cast<ffx::Context*>(&context_), &desc.header) != ffx::kReturnOk) {
            return fsr::JitterPhaseCount(last_render_size_.width, max_upscale_.width);
        }
        return phase_count;
    }

    Status Dispatch(const FrameContext& frame) override {
        if (context_ == nullptr) {
            return Status::Fail(ErrorCode::kNotInitialised, "upscaler context is not created");
        }
        // Hard gate: FSR's temporal upscaler is meaningless without depth and
        // motion vectors. Refusing here is what keeps this from degenerating
        // into "a resize that claims to be FSR".
        if (!frame.availability.SufficientForUpscaling()) {
            return Status::Fail(ErrorCode::kSceneInputsUnavailable,
                                "colour, depth and motion vectors are all required for FSR "
                                "upscaling and at least one was not available this frame");
        }
        if (frame.command_list == nullptr || frame.output.resource == nullptr) {
            return Status::Fail(ErrorCode::kInvalidArgument, "no command list or output resource");
        }

        last_render_size_ = frame.render_size;

        ffx::DispatchDescUpscale desc{};
        desc.header.type = ffx::kDispatchDescTypeUpscale;
        desc.commandList = frame.command_list;
        desc.color = DescribeResource(frame.color);
        desc.depth = DescribeResource(frame.depth);
        desc.motionVectors = DescribeResource(frame.motion_vectors);
        desc.exposure = DescribeResource(frame.exposure);
        desc.reactive = DescribeResource(frame.reactive);
        desc.transparencyAndComposition = DescribeResource(frame.transparency_and_composition);
        desc.output = DescribeResource(frame.output);

        // FSR wants the negated jitter it was rendered with, matching AMD's
        // reference integration.
        desc.jitterOffset.x = -frame.jitter_x;
        desc.jitterOffset.y = -frame.jitter_y;
        desc.motionVectorScale.x = frame.motion_vector_scale_x;
        desc.motionVectorScale.y = frame.motion_vector_scale_y;
        desc.renderSize.width = frame.render_size.width;
        desc.renderSize.height = frame.render_size.height;
        desc.upscaleSize.width = frame.upscale_size.width;
        desc.upscaleSize.height = frame.upscale_size.height;

        desc.enableSharpening = sharpening_.enabled;
        desc.sharpness = sharpening_.strength;
        desc.frameTimeDelta = frame.frame_time_delta_ms;
        desc.preExposure = frame.pre_exposure > 0.0f ? frame.pre_exposure : 1.0f;
        desc.reset = frame.reset_history || frame.camera.discontinuity;

        desc.cameraNear = frame.camera.near_plane;
        desc.cameraFar = frame.camera.far_plane;
        desc.cameraFovAngleVertical = frame.camera.fov_vertical_radians;
        desc.viewSpaceToMetersFactor = view_space_to_meters_;

        desc.flags = 0;
        if (debug_view_) desc.flags |= ffx::kUpscaleFlagDrawDebugView;
        if (frame.color_is_srgb_encoded) desc.flags |= ffx::kUpscaleFlagNonLinearColorSrgb;
        if (frame.color_is_pq_encoded) desc.flags |= ffx::kUpscaleFlagNonLinearColorPq;

        const uint32_t code = runtime_.Dispatch(&context_, &desc.header);
        if (code != ffx::kReturnOk) {
            return Status::Fail(ErrorCode::kSdkRejected,
                                std::string("upscale dispatch failed: ") +
                                    ffx::ReturnCodeToString(code));
        }
        return Status::Ok();
    }

private:
    Runtime& runtime_;
    ffx::Context context_ = nullptr;
    ProviderInfo provider_;
    Extent max_render_;
    Extent max_upscale_;
    Extent last_render_size_;
    uint32_t create_flags_ = 0;
    uint64_t gpu_memory_bytes_ = 0;
    UpscalerTuning tuning_;
    SharpeningSettings sharpening_;
    bool debug_view_ = false;
    float view_space_to_meters_ = 1.0f;
};

}  // namespace

Result<std::unique_ptr<IUpscaler>> CreateFfxUpscaler(Runtime& runtime,
                                                     const UpscalerCreateInfo& info,
                                                     const Settings& settings) {
    if (info.device == nullptr) {
        return Error(ErrorCode::kInvalidArgument, "no D3D12 device");
    }
    if (!info.max_render_size.valid() || !info.max_upscale_size.valid()) {
        return Error(ErrorCode::kInvalidArgument, "render/upscale sizes are not set");
    }

    Result<std::vector<ProviderInfo>> providers =
        runtime.EnumerateProviders(ffx::kCreateContextDescTypeUpscale, info.device);
    if (!providers) return providers.error();

    for (const ProviderInfo& provider : providers.value()) {
        BFSR_INFO("upscale provider available: %s (%s, id=0x%llx)", provider.version_name.c_str(),
                  ToString(provider.generation),
                  static_cast<unsigned long long>(provider.version_id));
    }

    const ProviderSelection selection = SelectProvider(providers.value(), info.request);
    if (!selection.found) {
        return Error(ErrorCode::kUnsupportedHardware, selection.reason);
    }
    BFSR_INFO("upscaler: %s", selection.reason.c_str());

    uint32_t flags = 0;
    if (info.hdr) flags |= ffx::kUpscaleEnableHighDynamicRange;
    if (info.depth_inverted) flags |= ffx::kUpscaleEnableDepthInverted;
    if (info.depth_infinite) flags |= ffx::kUpscaleEnableDepthInfinite;
    if (info.auto_exposure) flags |= ffx::kUpscaleEnableAutoExposure;
    if (info.debug_checking) flags |= ffx::kUpscaleEnableDebugChecking;
    if (info.debug_visualisation) flags |= ffx::kUpscaleEnableDebugVisualization;
    if (info.motion_vectors_include_jitter) {
        flags |= ffx::kUpscaleEnableMotionVectorsJitterCancellation;
    }
    if (info.display_resolution_motion_vectors) {
        flags |= ffx::kUpscaleEnableDisplayResolutionMotionVectors;
    }

    auto upscaler = std::make_unique<FfxUpscaler>(runtime, selection.provider,
                                                  info.max_render_size, info.max_upscale_size,
                                                  flags);

    ffx::CreateContextDescUpscale create{};
    create.header.type = ffx::kCreateContextDescTypeUpscale;
    create.flags = flags;
    create.maxRenderSize.width = info.max_render_size.width;
    create.maxRenderSize.height = info.max_render_size.height;
    create.maxUpscaleSize.width = info.max_upscale_size.width;
    create.maxUpscaleSize.height = info.max_upscale_size.height;

    ffx::CreateBackendDX12Desc backend{};
    backend.header.type = ffx::kCreateContextDescTypeBackendDx12;
    backend.device = static_cast<ID3D12Device*>(info.device);

    ffx::CreateContextDescUpscaleVersion header_version{};
    header_version.header.type = ffx::kCreateContextDescTypeUpscaleVersion;
    header_version.version = ffx::kUpscalerVersion;

    ffx::OverrideVersion version_override{};
    version_override.header.type = ffx::kDescTypeOverrideVersion;
    version_override.versionId = selection.provider.version_id;

    ChainAfter(&create.header, &backend.header);
    ChainAfter(&create.header, &header_version.header);
    // Auto mode still pins the provider it chose, so a driver update cannot
    // silently swap the implementation out from under a saved configuration.
    ChainAfter(&create.header, &version_override.header);

    const uint32_t code = runtime.CreateContext(upscaler->context_slot(), &create.header);
    if (code != ffx::kReturnOk) {
        return Error(ErrorCode::kSdkRejected,
                     std::string("could not create the FSR upscaling context (") +
                         ffx::ReturnCodeToString(code) + ") for provider " +
                         selection.provider.version_name);
    }

    upscaler->set_sharpening(settings.sharpening);
    upscaler->set_tuning(settings.tuning);
    upscaler->set_debug_view(settings.debug.upscaler_debug_view);
    upscaler->set_view_space_to_meters(settings.view_space_to_meters);
    upscaler->ApplyTuning();

    // Which inputs this provider considers mandatory. Logged so a support
    // report shows whether, say, FSR 4 started demanding a resource FSR 3 did
    // not, rather than us discovering it as a dispatch failure.
    ffx::QueryDescUpscaleGetResourceRequirements requirements{};
    requirements.header.type = ffx::kQueryDescTypeUpscaleGetResourceRequirements;
    if (runtime.Query(upscaler->context_slot(), &requirements.header) == ffx::kReturnOk) {
        BFSR_INFO("upscaler resource requirements: required=0x%llx optional=0x%llx",
                  static_cast<unsigned long long>(requirements.required_resources),
                  static_cast<unsigned long long>(requirements.optional_resources));
    }

    // VRAM cost, so the overlay can show it and users can correlate
    // out-of-memory reports with quality settings.
    ffx::EffectMemoryUsage usage{};
    ffx::QueryDescUpscaleGetGPUMemoryUsage memory{};
    memory.header.type = ffx::kQueryDescTypeUpscaleGpuMemoryUsage;
    memory.gpuMemoryUsageUpscaler = &usage;
    if (runtime.Query(upscaler->context_slot(), &memory.header) == ffx::kReturnOk) {
        BFSR_INFO("upscaler VRAM: %.1f MiB (%.1f MiB aliasable)",
                  static_cast<double>(usage.totalUsageInBytes) / (1024.0 * 1024.0),
                  static_cast<double>(usage.aliasableUsageInBytes) / (1024.0 * 1024.0));
        upscaler->set_gpu_memory_bytes(usage.totalUsageInBytes);
    }

    return std::unique_ptr<IUpscaler>(std::move(upscaler));
}

}  // namespace bfsr::fsr

#endif  // _WIN32
