// beamng-fsr — the per-swapchain FSR pipeline.
//
// Owns the command recording resources, the upscaler and the frame generator,
// and runs them between the game finishing a frame and the frame reaching the
// display.
#pragma once

#include <windows.h>

#include <d3d12.h>
#include <dxgi1_6.h>

#include <memory>
#include <string>
#include <vector>

#include "beamng/bridge.h"
#include "fsr/frame_generator.h"
#include "fsr/upscaler.h"

namespace bfsr::renderer {

class PresentPipeline {
public:
    PresentPipeline(ID3D12Device* device, ID3D12CommandQueue* queue, IDXGISwapChain1* swapchain,
                    fsr::Extent render_size, fsr::Extent output_size);
    ~PresentPipeline();

    PresentPipeline(const PresentPipeline&) = delete;
    PresentPipeline& operator=(const PresentPipeline&) = delete;

    /// Creates the command resources and the FSR contexts. Failure is not
    /// fatal: the pipeline reports itself inactive and the caller blits
    /// instead, so the game keeps running.
    Status Initialise();

    /// Runs upscaling (and frame-generation preparation) for one frame.
    /// `game_back_buffer` is the render-resolution texture the game drew into;
    /// `output` is the real swapchain's back buffer.
    ///
    /// Returns false when FSR did not run, in which case the caller must get
    /// the frame to `output` some other way.
    bool ExecuteFrame(ID3D12Resource* game_back_buffer, ID3D12Resource* output);

    bool upscaling_active() const { return upscaler_ != nullptr && upscaler_->active(); }

    /// Frame generation is created together with the swapchain it replaces, so
    /// it is handed in rather than built here. Ownership transfers.
    void SetFrameGenerator(std::unique_ptr<fsr::IFrameGenerator> generator);

    /// Fills a status report for the in-game UI.
    void FillStatus(beamng::StatusReport* report) const;

private:
    struct FrameResources {
        ID3D12CommandAllocator* allocator = nullptr;
        uint64_t fence_value = 0;
    };

    Status CreateCommandResources();
    void DestroyCommandResources();
    void RebuildEffects();
    void WaitForFrameSlot(size_t index);

    ID3D12Device* device_ = nullptr;
    ID3D12CommandQueue* queue_ = nullptr;
    IDXGISwapChain1* swapchain_ = nullptr;
    fsr::Extent render_size_;
    fsr::Extent output_size_;

    static constexpr size_t kFrameSlots = 3;
    std::vector<FrameResources> frames_;
    ID3D12GraphicsCommandList* command_list_ = nullptr;
    ID3D12Fence* fence_ = nullptr;
    HANDLE fence_event_ = nullptr;
    uint64_t next_fence_value_ = 1;
    size_t frame_slot_ = 0;

    std::unique_ptr<fsr::IUpscaler> upscaler_;
    std::unique_ptr<fsr::IFrameGenerator> frame_generator_;

    uint64_t frame_id_ = 0;
    uint64_t last_discontinuity_ = 0;
    LARGE_INTEGER last_present_ticks_{};
    LARGE_INTEGER tick_frequency_{};

    /// Snapshot of the settings the current contexts were built from, so a
    /// change can be detected and the effects rebuilt.
    Settings effect_settings_;
    bool effects_built_ = false;
    std::string last_failure_;
    std::string scene_input_report_;
    bool depth_available_ = false;
    bool motion_vectors_available_ = false;
};

}  // namespace bfsr::renderer
