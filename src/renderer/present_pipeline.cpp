#include "renderer/present_pipeline.h"

#include "core/log.h"
#include "fsr/format_map.h"
#include "renderer/mod_instance.h"
#include "renderer/resource_registry.h"

namespace bfsr::renderer {
namespace {

/// Translates a tracked D3D12 state into the FidelityFX state enumeration.
uint32_t ToFfxState(D3D12_RESOURCE_STATES state) {
    if ((state & D3D12_RESOURCE_STATE_UNORDERED_ACCESS) != 0) return ffx::kStateUnorderedAccess;
    if ((state & D3D12_RESOURCE_STATE_RENDER_TARGET) != 0) return ffx::kStateRenderTarget;
    if ((state & D3D12_RESOURCE_STATE_DEPTH_WRITE) != 0) return ffx::kStateDepthAttachment;
    if ((state & D3D12_RESOURCE_STATE_COPY_DEST) != 0) return ffx::kStateCopyDest;
    if ((state & D3D12_RESOURCE_STATE_COPY_SOURCE) != 0) return ffx::kStateCopySrc;
    if ((state & D3D12_RESOURCE_STATE_PIXEL_SHADER_RESOURCE) != 0 &&
        (state & D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE) != 0) {
        return ffx::kStatePixelComputeRead;
    }
    if ((state & D3D12_RESOURCE_STATE_PIXEL_SHADER_RESOURCE) != 0) return ffx::kStatePixelRead;
    if ((state & D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE) != 0) {
        return ffx::kStateComputeRead;
    }
    if (state == D3D12_RESOURCE_STATE_PRESENT) return ffx::kStatePresent;
    return ffx::kStateCommon;
}

fsr::TrackedResource Track(ID3D12Resource* resource, D3D12_RESOURCE_STATES state) {
    fsr::TrackedResource tracked;
    tracked.resource = resource;
    tracked.ffx_state = ToFfxState(state);
    return tracked;
}

bool SettingsAffectEffects(const Settings& a, const Settings& b) {
    return a.enabled != b.enabled || a.upscaler != b.upscaler || a.quality != b.quality ||
           a.hdr != b.hdr || a.depth.inverted != b.depth.inverted ||
           a.depth.infinite_far_plane != b.depth.infinite_far_plane ||
           a.frame_generation.selection != b.frame_generation.selection ||
           a.debug.ffx_debug_checking != b.debug.ffx_debug_checking ||
           a.debug.upscaler_debug_view != b.debug.upscaler_debug_view;
}

}  // namespace

PresentPipeline::PresentPipeline(ID3D12Device* device, ID3D12CommandQueue* queue,
                                 IDXGISwapChain1* swapchain, fsr::Extent render_size,
                                 fsr::Extent output_size)
    : device_(device),
      queue_(queue),
      swapchain_(swapchain),
      render_size_(render_size),
      output_size_(output_size) {
    ::QueryPerformanceFrequency(&tick_frequency_);
    ::QueryPerformanceCounter(&last_present_ticks_);
}

PresentPipeline::~PresentPipeline() {
    // Effects first: the frame-generation swapchain must stop calling back
    // before the command resources it uses are released.
    frame_generator_.reset();
    upscaler_.reset();
    DestroyCommandResources();
}

Status PresentPipeline::CreateCommandResources() {
    frames_.resize(kFrameSlots);
    for (FrameResources& frame : frames_) {
        if (FAILED(device_->CreateCommandAllocator(
                D3D12_COMMAND_LIST_TYPE_DIRECT, __uuidof(ID3D12CommandAllocator),
                reinterpret_cast<void**>(&frame.allocator)))) {
            return Status::Fail(ErrorCode::kResourceCreation, "CreateCommandAllocator failed");
        }
    }
    if (FAILED(device_->CreateCommandList(0, D3D12_COMMAND_LIST_TYPE_DIRECT,
                                          frames_[0].allocator, nullptr,
                                          __uuidof(ID3D12GraphicsCommandList),
                                          reinterpret_cast<void**>(&command_list_)))) {
        return Status::Fail(ErrorCode::kResourceCreation, "CreateCommandList failed");
    }
    command_list_->Close();

    if (FAILED(device_->CreateFence(0, D3D12_FENCE_FLAG_NONE, __uuidof(ID3D12Fence),
                                    reinterpret_cast<void**>(&fence_)))) {
        return Status::Fail(ErrorCode::kResourceCreation, "CreateFence failed");
    }
    fence_event_ = ::CreateEventA(nullptr, FALSE, FALSE, nullptr);
    if (fence_event_ == nullptr) {
        return Status::Fail(ErrorCode::kResourceCreation, "CreateEvent failed");
    }
    return Status::Ok();
}

void PresentPipeline::DestroyCommandResources() {
    if (fence_ != nullptr && fence_event_ != nullptr) {
        // Make sure nothing we recorded is still in flight before releasing.
        const uint64_t final_value = next_fence_value_++;
        if (queue_ != nullptr) queue_->Signal(fence_, final_value);
        if (fence_->GetCompletedValue() < final_value) {
            fence_->SetEventOnCompletion(final_value, fence_event_);
            ::WaitForSingleObject(fence_event_, 2000);
        }
    }
    if (command_list_ != nullptr) {
        command_list_->Release();
        command_list_ = nullptr;
    }
    for (FrameResources& frame : frames_) {
        if (frame.allocator != nullptr) frame.allocator->Release();
    }
    frames_.clear();
    if (fence_ != nullptr) {
        fence_->Release();
        fence_ = nullptr;
    }
    if (fence_event_ != nullptr) {
        ::CloseHandle(fence_event_);
        fence_event_ = nullptr;
    }
}

Status PresentPipeline::Initialise() {
    const Status created = CreateCommandResources();
    if (!created) return created;
    RebuildEffects();
    return Status::Ok();
}

void PresentPipeline::WaitForFrameSlot(size_t index) {
    const uint64_t wanted = frames_[index].fence_value;
    if (wanted == 0 || fence_->GetCompletedValue() >= wanted) return;
    fence_->SetEventOnCompletion(wanted, fence_event_);
    ::WaitForSingleObject(fence_event_, INFINITE);
}

void PresentPipeline::RebuildEffects() {
    ModInstance& mod = ModInstance::Instance();
    const Settings& settings = mod.settings();
    effect_settings_ = settings;
    effects_built_ = true;
    last_failure_.clear();

    upscaler_.reset();

    if (!settings.enabled) {
        upscaler_ = std::make_unique<fsr::DisabledUpscaler>("disabled in configuration");
        if (frame_generator_ != nullptr) frame_generator_->SetGenerationEnabled(false);
        return;
    }

    const hw::CapabilityMatrix& capabilities = mod.capabilities();
    const bool wants_upscaling = settings.upscaler != UpscalerSelection::kOff;
    const bool wants_frame_generation =
        settings.frame_generation.selection != FrameGenSelection::kOff;

    fsr::ProviderRequest upscale_request = fsr::ProviderRequest::kAuto;
    bool enable_upscaling = wants_upscaling;
    bool enable_frame_generation = wants_frame_generation;

    if (settings.upscaler == UpscalerSelection::kAuto ||
        settings.frame_generation.selection == FrameGenSelection::kAuto) {
        const hw::AutoDecision decision =
            hw::DecideAuto(capabilities, wants_upscaling, wants_frame_generation);
        BFSR_INFO("auto mode: %s", decision.explanation.c_str());
        if (settings.upscaler == UpscalerSelection::kAuto) {
            upscale_request = decision.upscaler_request;
            enable_upscaling = decision.enable_upscaling;
        }
        if (settings.frame_generation.selection == FrameGenSelection::kAuto) {
            enable_frame_generation = decision.enable_frame_generation;
        }
    }
    if (settings.upscaler == UpscalerSelection::kFsr3) upscale_request = fsr::ProviderRequest::kFsr3;
    if (settings.upscaler == UpscalerSelection::kFsr4) upscale_request = fsr::ProviderRequest::kFsr4;
    const bool hdr = settings.hdr == HdrMode::kForceOn ||
                     (settings.hdr == HdrMode::kAuto && mod.renderer_info().hdr_output);

    if (enable_upscaling && mod.runtime().loaded()) {
        fsr::UpscalerCreateInfo info;
        info.device = device_;
        info.max_render_size = render_size_;
        info.max_upscale_size = output_size_;
        info.request = upscale_request;
        info.hdr = hdr;
        info.depth_inverted = settings.depth.inverted;
        info.depth_infinite = settings.depth.infinite_far_plane;
        info.auto_exposure = true;  // BeamNG does not publish its exposure value
        info.debug_checking = settings.debug.ffx_debug_checking;
        info.debug_visualisation = settings.debug.upscaler_debug_view;
        info.tuning = settings.tuning;

        auto created = fsr::CreateFfxUpscaler(mod.runtime(), info, settings);
        if (created) {
            upscaler_ = std::move(created.value());
        } else {
            last_failure_ = created.error().Describe();
            BFSR_ERROR("upscaler unavailable: %s", last_failure_.c_str());
            upscaler_ = std::make_unique<fsr::DisabledUpscaler>(created.error().message());
        }
    } else {
        upscaler_ = std::make_unique<fsr::DisabledUpscaler>(
            enable_upscaling ? "the FidelityFX runtime is not loaded" : "off");
    }

    // The frame generator itself was built when the swapchain was created (it
    // has to be: it replaces the swapchain). All that changes here is whether
    // it is producing frames, which is a live toggle rather than a rebuild.
    if (frame_generator_ != nullptr) {
        frame_generator_->SetGenerationEnabled(enable_frame_generation);
    }
}

void PresentPipeline::SetFrameGenerator(std::unique_ptr<fsr::IFrameGenerator> generator) {
    frame_generator_ = std::move(generator);
    if (frame_generator_ != nullptr) {
        const Settings& settings = ModInstance::Instance().settings();
        frame_generator_->SetGenerationEnabled(
            settings.enabled && settings.frame_generation.selection != FrameGenSelection::kOff);
    }
}

bool PresentPipeline::ExecuteFrame(ID3D12Resource* game_back_buffer, ID3D12Resource* output) {
    ModInstance& mod = ModInstance::Instance();
    const uint64_t now_ms = mod.NowMs();
    mod.Poll(now_ms);

    if (!effects_built_ || SettingsAffectEffects(mod.settings(), effect_settings_)) {
        // A settings change means new contexts. Everything in flight must
        // finish first, because the contexts own GPU resources it references.
        if (fence_ != nullptr && queue_ != nullptr) {
            const uint64_t value = next_fence_value_++;
            queue_->Signal(fence_, value);
            if (fence_->GetCompletedValue() < value) {
                fence_->SetEventOnCompletion(value, fence_event_);
                ::WaitForSingleObject(fence_event_, INFINITE);
            }
        }
        RebuildEffects();
    }

    if (upscaler_ == nullptr || !upscaler_->active()) return false;
    if (game_back_buffer == nullptr || output == nullptr) return false;

    ResourceRegistry& registry = ResourceRegistry::Instance();
    const SceneInputClassification classification = registry.ClassifyAndResetFrame(render_size_);
    if (classification.report != scene_input_report_) {
        scene_input_report_ = classification.report;
        BFSR_INFO("scene inputs: %s", scene_input_report_.c_str());
    }
    depth_available_ = classification.found_depth;
    motion_vectors_available_ = classification.found_motion_vectors;

    // No depth or no motion vectors means no FSR. Upscaling the colour buffer
    // on its own would not be FSR at all, so we decline and let the caller
    // blit the frame through untouched.
    if (!classification.found_depth || !classification.found_motion_vectors) return false;

    ID3D12Resource* depth = registry.Lookup(classification.depth_id);
    ID3D12Resource* motion_vectors = registry.Lookup(classification.motion_vector_id);
    if (depth == nullptr || motion_vectors == nullptr) return false;

    WaitForFrameSlot(frame_slot_);
    FrameResources& frame = frames_[frame_slot_];
    frame.allocator->Reset();
    command_list_->Reset(frame.allocator, nullptr);

    // The game leaves its back buffer in the present state; FSR reads it as a
    // shader resource and writes the swapchain buffer as a UAV.
    D3D12_RESOURCE_BARRIER barriers[2] = {};
    barriers[0].Type = D3D12_RESOURCE_BARRIER_TYPE_TRANSITION;
    barriers[0].Transition.pResource = game_back_buffer;
    barriers[0].Transition.Subresource = D3D12_RESOURCE_BARRIER_ALL_SUBRESOURCES;
    barriers[0].Transition.StateBefore = D3D12_RESOURCE_STATE_PRESENT;
    barriers[0].Transition.StateAfter = D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE;
    barriers[1].Type = D3D12_RESOURCE_BARRIER_TYPE_TRANSITION;
    barriers[1].Transition.pResource = output;
    barriers[1].Transition.Subresource = D3D12_RESOURCE_BARRIER_ALL_SUBRESOURCES;
    barriers[1].Transition.StateBefore = D3D12_RESOURCE_STATE_PRESENT;
    barriers[1].Transition.StateAfter = D3D12_RESOURCE_STATE_UNORDERED_ACCESS;
    command_list_->ResourceBarrier(2, barriers);

    LARGE_INTEGER now{};
    ::QueryPerformanceCounter(&now);
    const double delta_ms =
        tick_frequency_.QuadPart != 0
            ? static_cast<double>(now.QuadPart - last_present_ticks_.QuadPart) * 1000.0 /
                  static_cast<double>(tick_frequency_.QuadPart)
            : 16.6;
    last_present_ticks_ = now;

    const beamng::GameState& game = mod.bridge().game_state();

    fsr::FrameContext context;
    context.command_list = command_list_;
    context.color = Track(game_back_buffer, D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE);
    context.depth = Track(depth, registry.StateOf(classification.depth_id));
    context.motion_vectors =
        Track(motion_vectors, registry.StateOf(classification.motion_vector_id));
    context.output = Track(output, D3D12_RESOURCE_STATE_UNORDERED_ACCESS);
    context.render_size = render_size_;
    context.upscale_size = output_size_;
    context.frame_time_delta_ms = static_cast<float>(delta_ms);
    context.frame_id = ++frame_id_;

    context.availability.color = true;
    context.availability.depth = true;
    context.availability.motion_vectors = true;
    context.availability.camera_parameters = game.has_camera_intrinsics;
    // BeamNG does not expose projection jitter to mods, so the renderer is not
    // jittering and FSR must be told so rather than being handed a sequence it
    // is not actually seeing.
    context.availability.camera_jitter = game.engine_applies_jitter;
    context.jitter_x = 0.0f;
    context.jitter_y = 0.0f;

    if (game.has_camera_intrinsics) {
        context.camera.near_plane = game.camera_near;
        context.camera.far_plane = game.camera_far;
        context.camera.fov_vertical_radians = game.camera_fov_vertical_radians;
    }
    if (game.discontinuity_counter != last_discontinuity_) {
        last_discontinuity_ = game.discontinuity_counter;
        context.camera.discontinuity = true;
    }

    // BeamNG's #VelocityBuffer holds UV-space vectors, so the scale that turns
    // them into pixels is the render size. A future engine change to
    // pixel-space vectors is a configuration switch, not a code change.
    if (mod.settings().scene_inputs.motion_vectors_are_uv_space) {
        context.motion_vector_scale_x = static_cast<float>(render_size_.width);
        context.motion_vector_scale_y = static_cast<float>(render_size_.height);
    } else {
        context.motion_vector_scale_x = 1.0f;
        context.motion_vector_scale_y = 1.0f;
    }

    const Status dispatched = upscaler_->Dispatch(context);
    if (!dispatched) {
        if (last_failure_ != dispatched.error().Describe()) {
            last_failure_ = dispatched.error().Describe();
            BFSR_ERROR("upscale skipped: %s", last_failure_.c_str());
        }
        command_list_->Close();
        return false;
    }

    if (frame_generator_ != nullptr && frame_generator_->active()) {
        const Status prepared = frame_generator_->PrepareFrame(context);
        if (!prepared) BFSR_ERROR("%s", prepared.error().Describe().c_str());
    }

    barriers[0].Transition.StateBefore = D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE;
    barriers[0].Transition.StateAfter = D3D12_RESOURCE_STATE_PRESENT;
    barriers[1].Transition.StateBefore = D3D12_RESOURCE_STATE_UNORDERED_ACCESS;
    barriers[1].Transition.StateAfter = D3D12_RESOURCE_STATE_PRESENT;
    command_list_->ResourceBarrier(2, barriers);
    command_list_->Close();

    ID3D12CommandList* lists[] = {command_list_};
    queue_->ExecuteCommandLists(1, lists);

    frame.fence_value = next_fence_value_++;
    queue_->Signal(fence_, frame.fence_value);
    frame_slot_ = (frame_slot_ + 1) % kFrameSlots;
    return true;
}

void PresentPipeline::FillStatus(beamng::StatusReport* report) const {
    if (report == nullptr) return;
    report->render_size = render_size_;
    report->output_size = output_size_;
    report->depth_available = depth_available_;
    report->motion_vectors_available = motion_vectors_available_;
    report->jitter_available = false;

    if (upscaler_ != nullptr) {
        const fsr::UpscalerDescription description = upscaler_->Describe();
        report->upscaler_state =
            description.active
                ? std::string(fsr::ToString(description.generation)) + " " +
                      description.provider_name
                : std::string("off (") + description.provider_name + ")";
        report->gpu_upscaler_mib =
            static_cast<double>(description.gpu_memory_bytes) / (1024.0 * 1024.0);
    }
    if (frame_generator_ != nullptr) {
        const fsr::FrameGeneratorDescription description = frame_generator_->Describe();
        report->frame_generation_state =
            description.active ? std::string(fsr::ToString(description.generation)) + " " +
                                     description.provider_name
                               : std::string("off (") + description.provider_name + ")";
        report->gpu_frame_generation_mib =
            static_cast<double>(description.gpu_memory_bytes) / (1024.0 * 1024.0);
    }
    if (!last_failure_.empty()) report->warnings.push_back(last_failure_);
    if (!scene_input_report_.empty()) report->warnings.push_back(scene_input_report_);
}

}  // namespace bfsr::renderer
