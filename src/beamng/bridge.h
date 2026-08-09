// beamng-fsr — the link between the in-game Lua mod and this native module.
//
// WHY IT IS FILE-BASED
// --------------------
// BeamNG's Lua environment is sandboxed and its developers have confirmed that
// `ffi.load` and `package.loadlib` are denied, so a Lua mod cannot call into a
// native library and a native library cannot be called from Lua. The only
// channel both sides can use is the user folder on disk. That is enough for
// settings and slow-changing camera intrinsics; it is *not* enough for
// per-frame data, and this module does not pretend otherwise.
//
// Files, all under <BeamNG userfolder>/settings/fsr/:
//
//   config.json   written by the UI (or by hand), read by us
//   game.json     written by the Lua mod: BeamNG version, camera intrinsics
//   status.json   written by us, displayed by the UI
#pragma once

#include <cstdint>
#include <string>
#include <vector>

#include "core/settings.h"
#include "fsr/frame_context.h"
#include "hardware/capability.h"

namespace bfsr::beamng {

/// Slow-changing state the Lua mod publishes. Anything absent stays at its
/// default and the corresponding `has_*` flag stays false.
struct GameState {
    bool valid = false;

    std::string version_string;
    std::string renderer_name;

    bool has_camera_intrinsics = false;
    float camera_near = 0.0f;
    float camera_far = 0.0f;
    float camera_fov_vertical_radians = 0.0f;

    /// Incremented by the Lua mod on map load, vehicle change or camera-mode
    /// change. A change means temporal history must be discarded.
    uint64_t discontinuity_counter = 0;

    /// BeamNG only fills its #VelocityBuffer when lighting quality is at least
    /// "low"; the Lua mod reports whether that is currently the case.
    bool engine_motion_vectors_enabled = false;

    /// True only if BeamNG is applying the sub-pixel jitter sequence we asked
    /// for. No shipping BeamNG build exposes projection jitter to mods, so this
    /// is false unless a future engine version adds it.
    bool engine_applies_jitter = false;
};

/// What we publish back for the in-game UI to render.
struct StatusReport {
    std::string mod_version;
    std::string beamng_version;
    std::string renderer;
    bool active = false;
    std::string overall_message;

    hw::GpuInfo gpu;
    hw::RendererInfo renderer_info;
    hw::CapabilityMatrix capabilities;

    std::string upscaler_state;
    std::string frame_generation_state;
    fsr::Extent render_size;
    fsr::Extent output_size;
    /// Resolution the user should set in BeamNG for the selected quality mode.
    fsr::Extent recommended_game_resolution;

    bool depth_available = false;
    bool motion_vectors_available = false;
    bool jitter_available = false;
    bool hdr_active = false;

    double gpu_upscaler_mib = 0.0;
    double gpu_frame_generation_mib = 0.0;

    std::vector<std::string> warnings;
    std::string recent_log;
};

class Bridge {
public:
    /// `directory` is <BeamNG userfolder>/settings/fsr. Created if missing.
    void SetDirectory(std::string directory);
    const std::string& directory() const { return directory_; }

    std::string config_path() const;
    std::string game_state_path() const;
    std::string status_path() const;

    /// Re-reads config.json when its modification time changed. Returns true
    /// when `settings` was updated. Never fails destructively: a malformed file
    /// leaves the previous settings in place and records a warning.
    bool PollSettings(Settings* settings, std::string* warnings);

    /// Re-reads game.json on a throttle. `now_ms` is a monotonic timestamp.
    bool PollGameState(uint64_t now_ms);
    const GameState& game_state() const { return game_state_; }

    /// Writes status.json. Throttled to avoid hammering the disk from the
    /// present path; call it every frame and it will do the right thing.
    void PublishStatus(const StatusReport& report, uint64_t now_ms);

    /// Writes a default config.json if none exists, so a fresh install has a
    /// documented file to edit.
    void EnsureDefaultConfig();

    /// Interval between game.json reads, milliseconds.
    static constexpr uint64_t kGameStatePollIntervalMs = 250;
    /// Interval between status.json writes, milliseconds.
    static constexpr uint64_t kStatusPublishIntervalMs = 500;

private:
    std::string directory_;
    GameState game_state_;
    uint64_t last_game_state_poll_ms_ = 0;
    uint64_t last_status_publish_ms_ = 0;
    int64_t last_config_mtime_ = -1;
};

/// Best-effort location of the BeamNG user folder
/// (%LOCALAPPDATA%\BeamNG.drive\<version>\ when it can be determined).
std::string DefaultUserSettingsDirectory();

/// Parses a game.json document. Exposed for tests.
GameState ParseGameState(const json::Value& root);

/// Builds the status document. Exposed for tests.
json::Value BuildStatusJson(const StatusReport& report);

}  // namespace bfsr::beamng
