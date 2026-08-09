#include "beamng/bridge.h"

#include <sys/stat.h>

#include <cmath>

#include "beamng/version.h"
#include "core/log.h"
#include "fsr/quality.h"

#if defined(_WIN32)
#include <shlobj.h>
#include <windows.h>
#else
#include <cstdlib>
#endif

namespace bfsr::beamng {
namespace {

int64_t FileModificationTime(const std::string& path) {
#if defined(_WIN32)
    struct _stat64 info {};
    if (_stat64(path.c_str(), &info) != 0) return -1;
#else
    struct stat info {};
    if (stat(path.c_str(), &info) != 0) return -1;
#endif
    return static_cast<int64_t>(info.st_mtime);
}

void MakeDirectories(const std::string& path) {
    if (path.empty()) return;
    std::string partial;
    for (size_t i = 0; i <= path.size(); ++i) {
        if (i == path.size() || path[i] == '/' || path[i] == '\\') {
            if (partial.size() > 2) {
#if defined(_WIN32)
                ::CreateDirectoryA(partial.c_str(), nullptr);
#else
                ::mkdir(partial.c_str(), 0755);
#endif
            }
        }
        if (i < path.size()) partial += path[i];
    }
}

json::Value SupportJson(const hw::FeatureSupport& support) {
    json::Value value = json::Value::MakeObject();
    value.Set("level", hw::ToString(support.level));
    value.Set("reason", support.reason);
    return value;
}

json::Value ProvidersJson(const std::vector<fsr::ProviderInfo>& providers) {
    json::Value array = json::Value::MakeArray();
    for (const fsr::ProviderInfo& provider : providers) {
        json::Value item = json::Value::MakeObject();
        item.Set("name", provider.version_name);
        item.Set("generation", fsr::ToString(provider.generation));
        array.Push(item);
    }
    return array;
}

json::Value ExtentJson(const fsr::Extent& extent) {
    json::Value value = json::Value::MakeObject();
    value.Set("width", static_cast<double>(extent.width));
    value.Set("height", static_cast<double>(extent.height));
    return value;
}

}  // namespace

void Bridge::SetDirectory(std::string directory) {
    directory_ = std::move(directory);
    MakeDirectories(directory_);
}

std::string Bridge::config_path() const { return directory_ + "/config.json"; }
std::string Bridge::game_state_path() const { return directory_ + "/game.json"; }
std::string Bridge::status_path() const { return directory_ + "/status.json"; }

void Bridge::EnsureDefaultConfig() {
    if (directory_.empty()) return;
    if (FileModificationTime(config_path()) >= 0) return;
    Settings defaults;
    const Status written = json::WriteFile(config_path(), defaults.ToJson());
    if (!written) {
        BFSR_WARN("could not write a default configuration: %s", written.error().message().c_str());
    } else {
        BFSR_INFO("wrote default configuration to '%s'", config_path().c_str());
    }
}

bool Bridge::PollSettings(Settings* settings, std::string* warnings) {
    if (directory_.empty() || settings == nullptr) return false;
    const int64_t mtime = FileModificationTime(config_path());
    if (mtime < 0 || mtime == last_config_mtime_) return false;
    last_config_mtime_ = mtime;

    Result<json::Value> parsed = json::ParseFile(config_path());
    if (!parsed) {
        // Keep running on the previous settings: a half-saved file must not
        // take the renderer down.
        BFSR_ERROR("config.json is not valid JSON (%s); keeping previous settings",
                   parsed.error().message().c_str());
        if (warnings != nullptr) {
            *warnings += "config.json could not be parsed; previous settings kept";
        }
        return false;
    }

    std::string local_warnings;
    *settings = Settings::FromJson(parsed.value(), &local_warnings);
    if (!local_warnings.empty()) {
        BFSR_WARN("configuration adjusted:\n%s", local_warnings.c_str());
        if (warnings != nullptr) *warnings += local_warnings;
    }
    BFSR_INFO("configuration reloaded from '%s'", config_path().c_str());
    return true;
}

GameState ParseGameState(const json::Value& root) {
    GameState state;
    if (!root.is_object()) return state;

    state.valid = true;
    state.version_string = root["beamng_version"].AsString();
    state.renderer_name = root["renderer"].AsString();
    state.discontinuity_counter =
        static_cast<uint64_t>(root["discontinuity_counter"].AsNumber(0.0));
    state.engine_motion_vectors_enabled = root["motion_vectors_enabled"].AsBool(false);
    state.engine_applies_jitter = root["applies_jitter"].AsBool(false);

    const json::Value& camera = root["camera"];
    if (camera.is_object()) {
        const double near_plane = camera["near"].AsNumber(0.0);
        const double far_plane = camera["far"].AsNumber(0.0);
        const double fov_degrees = camera["fov_vertical_degrees"].AsNumber(0.0);
        // Only accept a physically sensible frustum; a zero near plane or an
        // inverted range would silently corrupt FSR's depth reconstruction.
        if (near_plane > 0.0 && far_plane > near_plane && fov_degrees > 1.0 &&
            fov_degrees < 179.0) {
            state.has_camera_intrinsics = true;
            state.camera_near = static_cast<float>(near_plane);
            state.camera_far = static_cast<float>(far_plane);
            state.camera_fov_vertical_radians =
                static_cast<float>(fov_degrees * 3.14159265358979323846 / 180.0);
        }
    }
    return state;
}

bool Bridge::PollGameState(uint64_t now_ms) {
    if (directory_.empty()) return false;
    if (now_ms - last_game_state_poll_ms_ < kGameStatePollIntervalMs &&
        last_game_state_poll_ms_ != 0) {
        return false;
    }
    last_game_state_poll_ms_ = now_ms;

    Result<json::Value> parsed = json::ParseFile(game_state_path());
    if (!parsed) {
        // Absent file is the normal case when the Lua mod is not installed.
        if (game_state_.valid) {
            BFSR_WARN("game.json disappeared or became unreadable: %s",
                      parsed.error().message().c_str());
        }
        game_state_ = GameState{};
        return false;
    }

    const GameState previous = game_state_;
    game_state_ = ParseGameState(parsed.value());
    return game_state_.discontinuity_counter != previous.discontinuity_counter ||
           game_state_.has_camera_intrinsics != previous.has_camera_intrinsics;
}

json::Value BuildStatusJson(const StatusReport& report) {
    json::Value root = json::Value::MakeObject();
    root.Set("mod_version", report.mod_version);
    root.Set("active", report.active);
    root.Set("message", report.overall_message);
    root.Set("beamng_version", report.beamng_version);
    root.Set("renderer", report.renderer);

    json::Value gpu = json::Value::MakeObject();
    gpu.Set("vendor", hw::ToString(report.gpu.vendor));
    gpu.Set("description", report.gpu.description);
    gpu.Set("device_id", static_cast<double>(report.gpu.device_id));
    gpu.Set("vram_mib", static_cast<double>(report.gpu.dedicated_video_memory_mib()));
    gpu.Set("driver_version", report.gpu.driver_version);
    root.Set("gpu", gpu);

    json::Value renderer = json::Value::MakeObject();
    renderer.Set("d3d12", report.renderer_info.d3d12);
    renderer.Set("feature_level", static_cast<double>(report.renderer_info.feature_level));
    renderer.Set("shader_model", static_cast<double>(report.renderer_info.shader_model));
    renderer.Set("wave_ops", report.renderer_info.wave_ops);
    renderer.Set("native_16bit_ops", report.renderer_info.native_16bit_ops);
    renderer.Set("hdr_output", report.renderer_info.hdr_output);
    root.Set("renderer_info", renderer);

    json::Value capabilities = json::Value::MakeObject();
    capabilities.Set("renderer", SupportJson(report.capabilities.renderer));
    capabilities.Set("upscaling_fsr3", SupportJson(report.capabilities.upscaling_fsr3));
    capabilities.Set("upscaling_fsr4", SupportJson(report.capabilities.upscaling_fsr4));
    capabilities.Set("frame_generation_fsr3",
                     SupportJson(report.capabilities.frame_generation_fsr3));
    capabilities.Set("frame_generation_fsr4",
                     SupportJson(report.capabilities.frame_generation_fsr4));
    capabilities.Set("hdr", SupportJson(report.capabilities.hdr));
    capabilities.Set("upscale_providers", ProvidersJson(report.capabilities.upscale_providers));
    capabilities.Set("frame_generation_providers",
                     ProvidersJson(report.capabilities.frame_generation_providers));
    root.Set("capabilities", capabilities);

    json::Value runtime = json::Value::MakeObject();
    runtime.Set("upscaler", report.upscaler_state);
    runtime.Set("frame_generation", report.frame_generation_state);
    runtime.Set("render_size", ExtentJson(report.render_size));
    runtime.Set("output_size", ExtentJson(report.output_size));
    runtime.Set("recommended_game_resolution", ExtentJson(report.recommended_game_resolution));
    runtime.Set("depth_available", report.depth_available);
    runtime.Set("motion_vectors_available", report.motion_vectors_available);
    runtime.Set("jitter_available", report.jitter_available);
    runtime.Set("hdr_active", report.hdr_active);
    runtime.Set("upscaler_vram_mib", report.gpu_upscaler_mib);
    runtime.Set("frame_generation_vram_mib", report.gpu_frame_generation_mib);
    root.Set("runtime", runtime);

    json::Value warnings = json::Value::MakeArray();
    for (const std::string& warning : report.warnings) warnings.Push(warning);
    root.Set("warnings", warnings);
    root.Set("recent_log", report.recent_log);

    return root;
}

void Bridge::PublishStatus(const StatusReport& report, uint64_t now_ms) {
    if (directory_.empty()) return;
    if (last_status_publish_ms_ != 0 &&
        now_ms - last_status_publish_ms_ < kStatusPublishIntervalMs) {
        return;
    }
    last_status_publish_ms_ = now_ms;
    const Status written = json::WriteFile(status_path(), BuildStatusJson(report));
    if (!written) {
        BFSR_DEBUG("could not publish status: %s", written.error().message().c_str());
    }
}

std::string DefaultUserSettingsDirectory() {
#if defined(_WIN32)
    char local_app_data[MAX_PATH] = {};
    if (FAILED(::SHGetFolderPathA(nullptr, CSIDL_LOCAL_APPDATA, nullptr, 0, local_app_data))) {
        return {};
    }
    const std::string base = std::string(local_app_data) + "\\BeamNG.drive";

    // BeamNG keeps one folder per release ("0.39", "0.40", ...). Pick the
    // newest, which is what a running game will be using.
    WIN32_FIND_DATAA find{};
    HANDLE handle = ::FindFirstFileA((base + "\\*").c_str(), &find);
    std::string best_name;
    Version best_version;
    if (handle != INVALID_HANDLE_VALUE) {
        do {
            if ((find.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) == 0) continue;
            const Version candidate = ParseVersion(find.cFileName);
            if (!candidate.known) continue;
            if (!best_version.known ||
                candidate.AtLeast(best_version.major, best_version.minor)) {
                best_version = candidate;
                best_name = find.cFileName;
            }
        } while (::FindNextFileA(handle, &find));
        ::FindClose(handle);
    }
    if (best_name.empty()) return base + "\\settings\\fsr";
    return base + "\\" + best_name + "\\settings\\fsr";
#else
    const char* home = std::getenv("HOME");
    return home != nullptr ? std::string(home) + "/.beamng-fsr" : std::string(".beamng-fsr");
#endif
}

}  // namespace bfsr::beamng
