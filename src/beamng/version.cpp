#include "beamng/version.h"

#include <algorithm>
#include <cctype>
#include <cstdio>
#include <tuple>
#include <vector>

#if defined(_WIN32)
#include <windows.h>
#endif

namespace bfsr::beamng {

std::string Version::ToString() const {
    if (!known) return "unknown";
    char buffer[64];
    std::snprintf(buffer, sizeof(buffer), "%u.%u.%u.%u", major, minor, patch, build);
    return buffer;
}

bool Version::AtLeast(uint32_t other_major, uint32_t other_minor) const {
    return std::tie(major, minor) >= std::tie(other_major, other_minor);
}

Version ParseVersion(const std::string& text) {
    Version version;
    std::vector<uint32_t> parts;
    uint32_t current = 0;
    bool in_number = false;

    for (const char c : text) {
        if (std::isdigit(static_cast<unsigned char>(c))) {
            current = current * 10 + static_cast<uint32_t>(c - '0');
            in_number = true;
        } else if (c == '.') {
            if (!in_number) return version;  // ".." or leading dot: not a version
            parts.push_back(current);
            current = 0;
            in_number = false;
        } else {
            return version;  // any other character: not a bare version string
        }
        if (parts.size() >= 4) return version;
    }
    if (in_number) parts.push_back(current);
    if (parts.size() < 2) return version;

    version.major = parts[0];
    version.minor = parts[1];
    version.patch = parts.size() > 2 ? parts[2] : 0;
    version.build = parts.size() > 3 ? parts[3] : 0;
    version.known = true;
    return version;
}

CompatibilityVerdict CheckCompatibility(const Version& version, bool d3d12_active) {
    CompatibilityVerdict verdict;

    if (!d3d12_active) {
        verdict.level = Compatibility::kUnsupported;
        verdict.message =
            "BeamNG is not running on Direct3D 12. AMD's FidelityFX API provides a DX12 backend "
            "only, so FSR cannot be applied to the DX11 or Vulkan renderer. Start BeamNG with "
            "-gfx d3d12 (the default on Windows since 0.39).";
        return verdict;
    }

    if (!version.known) {
        verdict.level = Compatibility::kUnknown;
        verdict.message =
            "could not read BeamNG's version resource; continuing because Direct3D 12 is active, "
            "but this build has not been checked against a known release";
        return verdict;
    }

    if (!version.AtLeast(kFirstD3d12Major, kFirstD3d12Minor)) {
        verdict.level = Compatibility::kUnknown;
        verdict.message =
            "BeamNG " + version.ToString() +
            " predates 0.39, where Direct3D 12 became the default renderer. Direct3D 12 is "
            "active, so the mod will try to run, but this combination is untested.";
        return verdict;
    }

    verdict.level = Compatibility::kSupported;
    verdict.message = "BeamNG " + version.ToString() + " on Direct3D 12";
    return verdict;
}

#if defined(_WIN32)

std::string RunningExecutableName() {
    char path[MAX_PATH * 2] = {};
    const DWORD length = ::GetModuleFileNameA(nullptr, path, sizeof(path));
    if (length == 0) return {};
    std::string full(path, length);
    const size_t slash = full.find_last_of("\\/");
    std::string name = slash == std::string::npos ? full : full.substr(slash + 1);
    std::transform(name.begin(), name.end(), name.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return name;
}

Version DetectRunningGameVersion() {
    Version version;
    char path[MAX_PATH * 2] = {};
    if (::GetModuleFileNameA(nullptr, path, sizeof(path)) == 0) return version;

    DWORD handle = 0;
    const DWORD size = ::GetFileVersionInfoSizeA(path, &handle);
    if (size == 0) return version;

    std::vector<unsigned char> buffer(size);
    if (!::GetFileVersionInfoA(path, handle, size, buffer.data())) return version;

    VS_FIXEDFILEINFO* fixed = nullptr;
    UINT fixed_size = 0;
    if (!::VerQueryValueA(buffer.data(), "\\", reinterpret_cast<LPVOID*>(&fixed), &fixed_size) ||
        fixed == nullptr || fixed_size == 0) {
        return version;
    }

    version.major = HIWORD(fixed->dwFileVersionMS);
    version.minor = LOWORD(fixed->dwFileVersionMS);
    version.patch = HIWORD(fixed->dwFileVersionLS);
    version.build = LOWORD(fixed->dwFileVersionLS);
    version.known = true;
    return version;
}

#endif  // _WIN32

}  // namespace bfsr::beamng
