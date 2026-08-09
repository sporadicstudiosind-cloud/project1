// beamng-fsr — BeamNG.drive version detection and compatibility policy.
//
// Version gating exists because the integration depends on which renderer
// BeamNG uses. Direct3D 12 became BeamNG's default Windows renderer in 0.39;
// before that the game ran on Direct3D 11, for which AMD's FidelityFX API
// ships no backend at all. Rather than fail obscurely inside the SDK, we say
// so up front.
#pragma once

#include <cstdint>
#include <string>

namespace bfsr::beamng {

struct Version {
    uint32_t major = 0;
    uint32_t minor = 0;
    uint32_t patch = 0;
    uint32_t build = 0;
    bool known = false;

    std::string ToString() const;

    /// Lexicographic comparison over (major, minor, patch, build).
    bool AtLeast(uint32_t other_major, uint32_t other_minor) const;
};

/// Parses "0.39.1.0", "0.39.1" or "0.39". Returns a Version with
/// `known == false` when the text is not a version at all.
Version ParseVersion(const std::string& text);

enum class Compatibility { kSupported, kUnknown, kUnsupported };

struct CompatibilityVerdict {
    Compatibility level = Compatibility::kUnknown;
    std::string message;
};

/// First BeamNG release whose default Windows renderer is Direct3D 12.
inline constexpr uint32_t kFirstD3d12Major = 0;
inline constexpr uint32_t kFirstD3d12Minor = 39;

/// Applies the compatibility policy. `d3d12_active` is what we actually
/// observed at runtime, which beats any version number: a user on an older
/// build who launched with -gfx d3d12 is fine, and a user on a new build who
/// forced DX11 is not.
CompatibilityVerdict CheckCompatibility(const Version& version, bool d3d12_active);

#if defined(_WIN32)
/// Reads the version resource of the running executable.
Version DetectRunningGameVersion();
/// Base name of the running executable, lowercased (e.g. "beamng.drive.x64.exe").
std::string RunningExecutableName();
#endif

}  // namespace bfsr::beamng
