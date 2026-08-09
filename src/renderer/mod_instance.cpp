#include "renderer/mod_instance.h"

#include <dxgi1_6.h>

#include "core/log.h"
#include "fsr/format_map.h"

namespace bfsr::renderer {
namespace {

HINSTANCE g_module = nullptr;

#ifndef D3D_SHADER_MODEL_6_8
// mingw-w64's d3dcommon.h predates the newer shader models; the values are the
// documented D3D_SHADER_MODEL constants.
#define D3D_SHADER_MODEL_6_8 static_cast<D3D_SHADER_MODEL>(0x68)
#endif

std::string DirectoryOf(HMODULE module) {
    char path[MAX_PATH * 2] = {};
    const DWORD length = ::GetModuleFileNameA(module, path, sizeof(path));
    if (length == 0) return {};
    std::string full(path, length);
    const size_t slash = full.find_last_of("\\/");
    return slash == std::string::npos ? std::string() : full.substr(0, slash);
}

/// Walks down from the newest shader model until the device accepts one.
uint32_t DetectShaderModel(ID3D12Device* device) {
    const D3D_SHADER_MODEL candidates[] = {
        static_cast<D3D_SHADER_MODEL>(0x69), static_cast<D3D_SHADER_MODEL>(0x68),
        static_cast<D3D_SHADER_MODEL>(0x67), static_cast<D3D_SHADER_MODEL>(0x66),
        static_cast<D3D_SHADER_MODEL>(0x65), static_cast<D3D_SHADER_MODEL>(0x64),
        static_cast<D3D_SHADER_MODEL>(0x63), static_cast<D3D_SHADER_MODEL>(0x62),
        static_cast<D3D_SHADER_MODEL>(0x61), static_cast<D3D_SHADER_MODEL>(0x60),
    };
    for (const D3D_SHADER_MODEL candidate : candidates) {
        D3D12_FEATURE_DATA_SHADER_MODEL feature{};
        feature.HighestShaderModel = candidate;
        if (SUCCEEDED(device->CheckFeatureSupport(D3D12_FEATURE_SHADER_MODEL, &feature,
                                                  sizeof(feature)))) {
            return static_cast<uint32_t>(feature.HighestShaderModel);
        }
    }
    return 0;
}

uint32_t DetectFeatureLevel(ID3D12Device* device) {
    D3D_FEATURE_LEVEL levels[] = {D3D_FEATURE_LEVEL_12_1, D3D_FEATURE_LEVEL_12_0,
                                  D3D_FEATURE_LEVEL_11_1, D3D_FEATURE_LEVEL_11_0};
    D3D12_FEATURE_DATA_FEATURE_LEVELS query{};
    query.NumFeatureLevels = ARRAYSIZE(levels);
    query.pFeatureLevelsRequested = levels;
    if (FAILED(device->CheckFeatureSupport(D3D12_FEATURE_FEATURE_LEVELS, &query, sizeof(query)))) {
        return 0;
    }
    return static_cast<uint32_t>(query.MaxSupportedFeatureLevel);
}

}  // namespace

ModInstance& ModInstance::Instance() {
    static ModInstance instance;
    return instance;
}

void ModInstance::SetModuleHandle(HINSTANCE module) { g_module = module; }

void ModInstance::NotifyProcessDetach() { Instance().shutting_down_ = true; }

std::string ModInstance::module_directory() const { return DirectoryOf(g_module); }

uint64_t ModInstance::NowMs() const {
    if (tick_frequency_.QuadPart == 0) return 0;
    LARGE_INTEGER now{};
    ::QueryPerformanceCounter(&now);
    return static_cast<uint64_t>((now.QuadPart - start_ticks_.QuadPart) * 1000 /
                                 tick_frequency_.QuadPart);
}

void ModInstance::EnsureInitialised() {
    std::lock_guard<std::mutex> lock(mutex_);
    if (initialised_) return;
    initialised_ = true;

    ::QueryPerformanceFrequency(&tick_frequency_);
    ::QueryPerformanceCounter(&start_ticks_);

    const std::string directory = beamng::DefaultUserSettingsDirectory();
    bridge_.SetDirectory(directory);

    Logger::Instance().Open(directory + "/beamng-fsr.log", LogLevel::kInfo);
    BFSR_INFO("beamng-fsr %s starting in '%s'", BFSR_VERSION_STRING,
              beamng::RunningExecutableName().c_str());
    BFSR_INFO("settings directory: %s", directory.c_str());

    bridge_.EnsureDefaultConfig();
    std::string warnings;
    settings_ = LoadSettingsOrDefaults(bridge_.config_path(), &warnings);
    if (!warnings.empty()) BFSR_WARN("configuration notes:\n%s", warnings.c_str());

    Logger::Instance().SetLevel(settings_.logging.level);
    Logger::Instance().SetDebuggerMirror(settings_.logging.mirror_to_debugger);

    game_version_ = beamng::DetectRunningGameVersion();
    BFSR_INFO("host executable version: %s", game_version_.ToString().c_str());

    // The FidelityFX binaries are looked for beside the module first, then in a
    // dedicated subfolder, then wherever the OS can find them.
    const std::string here = module_directory();
    const Status loaded = runtime_.Load({here, here + "\\fidelityfx", here + "\\beamng-fsr"});
    if (!loaded) {
        BFSR_ERROR("%s", loaded.error().Describe().c_str());
        BFSR_ERROR(
            "FSR will stay disabled. BeamNG itself is unaffected: this module forwards DXGI "
            "unchanged when it cannot run.");
    } else if (settings_.logging.forward_ffx_messages) {
        runtime_.EnableGlobalDebugMessages(0, settings_.logging.level >= LogLevel::kDebug);
    }
}

void ModInstance::OnDeviceKnown(ID3D12Device* device, IDXGIAdapter* adapter) {
    std::lock_guard<std::mutex> lock(mutex_);
    if (device_known_ || device == nullptr) return;
    device_known_ = true;

    renderer_info_.d3d12 = true;
    renderer_info_.feature_level = DetectFeatureLevel(device);
    renderer_info_.shader_model = DetectShaderModel(device);

    D3D12_FEATURE_DATA_D3D12_OPTIONS1 options1{};
    if (SUCCEEDED(device->CheckFeatureSupport(D3D12_FEATURE_D3D12_OPTIONS1, &options1,
                                              sizeof(options1)))) {
        renderer_info_.wave_ops = options1.WaveOps != FALSE;
        renderer_info_.wave_lane_count_min = options1.WaveLaneCountMin;
    }
    D3D12_FEATURE_DATA_D3D12_OPTIONS4 options4{};
    if (SUCCEEDED(device->CheckFeatureSupport(D3D12_FEATURE_D3D12_OPTIONS4, &options4,
                                              sizeof(options4)))) {
        renderer_info_.native_16bit_ops = options4.Native16BitShaderOpsSupported != FALSE;
    }

    if (adapter != nullptr) {
        IDXGIAdapter3* adapter3 = nullptr;
        if (SUCCEEDED(adapter->QueryInterface(__uuidof(IDXGIAdapter3),
                                              reinterpret_cast<void**>(&adapter3)))) {
            DXGI_ADAPTER_DESC2 desc{};
            if (SUCCEEDED(adapter3->GetDesc2(&desc))) {
                gpu_.vendor_id = desc.VendorId;
                gpu_.device_id = desc.DeviceId;
                gpu_.revision = desc.Revision;
                gpu_.vendor = hw::VendorFromPciId(desc.VendorId);
                gpu_.dedicated_video_memory = desc.DedicatedVideoMemory;
                gpu_.shared_system_memory = desc.SharedSystemMemory;
                gpu_.software_adapter = (desc.Flags & DXGI_ADAPTER_FLAG3_SOFTWARE) != 0;
                for (const WCHAR* c = desc.Description; *c != L'\0'; ++c) {
                    gpu_.description += (*c < 128) ? static_cast<char>(*c) : '?';
                }
            }
            adapter3->Release();
        }
    }

    BFSR_INFO("GPU: %s (%s, vendor 0x%04x, device 0x%04x, %llu MiB)", gpu_.description.c_str(),
              hw::ToString(gpu_.vendor), gpu_.vendor_id, gpu_.device_id,
              static_cast<unsigned long long>(gpu_.dedicated_video_memory_mib()));
    BFSR_INFO("D3D12: feature level 0x%x, shader model 0x%x, wave ops %s, native 16-bit %s",
              renderer_info_.feature_level, renderer_info_.shader_model,
              renderer_info_.wave_ops ? "yes" : "no",
              renderer_info_.native_16bit_ops ? "yes" : "no");

    compatibility_ = beamng::CheckCompatibility(game_version_, true);
    BFSR_INFO("compatibility: %s", compatibility_.message.c_str());

    std::vector<fsr::ProviderInfo> upscale_providers;
    std::vector<fsr::ProviderInfo> frame_generation_providers;
    if (runtime_.loaded()) {
        if (auto result =
                runtime_.EnumerateProviders(ffx::kCreateContextDescTypeUpscale, device)) {
            upscale_providers = result.value();
        } else {
            BFSR_ERROR("could not enumerate upscale providers: %s",
                       result.error().message().c_str());
        }
        if (auto result = runtime_.EnumerateProviders(
                ffx::kCreateContextDescTypeFrameGeneration, device)) {
            frame_generation_providers = result.value();
        } else {
            BFSR_ERROR("could not enumerate frame-generation providers: %s",
                       result.error().message().c_str());
        }
    }

    capabilities_ = hw::BuildCapabilityMatrix(gpu_, renderer_info_, upscale_providers,
                                              frame_generation_providers);
    BFSR_INFO("capability: renderer=%s upscale_fsr3=%s upscale_fsr4=%s fg_fsr3=%s fg_fsr4=%s",
              hw::ToString(capabilities_.renderer.level),
              hw::ToString(capabilities_.upscaling_fsr3.level),
              hw::ToString(capabilities_.upscaling_fsr4.level),
              hw::ToString(capabilities_.frame_generation_fsr3.level),
              hw::ToString(capabilities_.frame_generation_fsr4.level));
}

void ModInstance::Poll(uint64_t now_ms) {
    std::string warnings;
    if (bridge_.PollSettings(&settings_, &warnings)) {
        Logger::Instance().SetLevel(settings_.logging.level);
        Logger::Instance().SetDebuggerMirror(settings_.logging.mirror_to_debugger);
    }
    bridge_.PollGameState(now_ms);
}

}  // namespace bfsr::renderer
