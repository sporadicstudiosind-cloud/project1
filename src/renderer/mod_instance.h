// beamng-fsr — process-wide state.
//
// Owns the things there is exactly one of: the log, the configuration, the
// bridge to the BeamNG-side Lua mod, the FidelityFX runtime and the capability
// matrix. Swapchains come and go; this does not.
#pragma once

#include <windows.h>

#include <d3d12.h>
#include <dxgi1_6.h>

#include <mutex>
#include <string>

#include "beamng/bridge.h"
#include "beamng/version.h"
#include "core/settings.h"
#include "fsr/runtime.h"
#include "hardware/capability.h"

namespace bfsr::renderer {

class ModInstance {
public:
    static ModInstance& Instance();
    static void SetModuleHandle(HINSTANCE module);
    static void NotifyProcessDetach();

    /// One-time setup: log file, configuration, FidelityFX runtime. Runs on
    /// the first DXGI call rather than in DllMain, so it is not under the
    /// loader lock.
    void EnsureInitialised();

    /// Called once a D3D12 device is known. Fills in GPU/renderer information
    /// and builds the capability matrix.
    void OnDeviceKnown(ID3D12Device* device, IDXGIAdapter* adapter);

    bool initialised() const { return initialised_; }
    bool shutting_down() const { return shutting_down_; }

    Settings& settings() { return settings_; }
    beamng::Bridge& bridge() { return bridge_; }
    fsr::Runtime& runtime() { return runtime_; }
    const hw::CapabilityMatrix& capabilities() const { return capabilities_; }
    const hw::GpuInfo& gpu() const { return gpu_; }
    hw::RendererInfo& renderer_info() { return renderer_info_; }
    const beamng::CompatibilityVerdict& compatibility() const { return compatibility_; }

    /// Directory the module itself lives in; the FidelityFX binaries are
    /// looked for here first.
    std::string module_directory() const;

    /// Re-reads config.json and game.json. Cheap enough to call every frame.
    void Poll(uint64_t now_ms);

    void PublishStatus(const beamng::StatusReport& report, uint64_t now_ms) {
        bridge_.PublishStatus(report, now_ms);
    }

    /// Milliseconds since the module loaded, monotonic.
    uint64_t NowMs() const;

private:
    ModInstance() = default;

    std::mutex mutex_;
    bool initialised_ = false;
    bool shutting_down_ = false;
    bool device_known_ = false;

    Settings settings_;
    beamng::Bridge bridge_;
    fsr::Runtime runtime_;
    hw::GpuInfo gpu_;
    hw::RendererInfo renderer_info_;
    hw::CapabilityMatrix capabilities_;
    beamng::Version game_version_;
    beamng::CompatibilityVerdict compatibility_;
    LARGE_INTEGER start_ticks_{};
    LARGE_INTEGER tick_frequency_{};
};

}  // namespace bfsr::renderer
