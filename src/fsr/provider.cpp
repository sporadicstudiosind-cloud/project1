#include "fsr/provider.h"

#include <algorithm>
#include <cstdio>
#include <tuple>

namespace bfsr::fsr {
namespace {

Generation GenerationFromMajor(uint32_t major) {
    switch (major) {
        case 2: return Generation::kFsr2;
        case 3: return Generation::kFsr3;
        case 4: return Generation::kFsr4;
        default: return Generation::kUnknown;
    }
}

/// Parses "3.1.5" / "4.1.1". Returns false when the string is not a dotted
/// triple of decimal integers.
bool ParseDottedTriple(const std::string& text, uint32_t* major, uint32_t* minor,
                       uint32_t* patch) {
    unsigned a = 0, b = 0, c = 0;
    int consumed = 0;
    if (std::sscanf(text.c_str(), "%u.%u.%u%n", &a, &b, &c, &consumed) != 3) return false;
    if (consumed != static_cast<int>(text.size())) return false;
    *major = a;
    *minor = b;
    *patch = c;
    return true;
}

int GenerationRank(Generation generation) {
    switch (generation) {
        case Generation::kFsr4: return 3;
        case Generation::kFsr3: return 2;
        case Generation::kFsr2: return 1;
        case Generation::kUnknown: return 0;
    }
    return 0;
}

}  // namespace

const char* ToString(Generation generation) noexcept {
    switch (generation) {
        case Generation::kUnknown: return "unknown";
        case Generation::kFsr2: return "fsr2";
        case Generation::kFsr3: return "fsr3";
        case Generation::kFsr4: return "fsr4";
    }
    return "unknown";
}

ProviderInfo MakeProviderInfo(uint64_t version_id, const std::string& version_name) {
    ProviderInfo info;
    info.version_id = version_id;
    info.version_name = version_name;

    if (!ParseDottedTriple(version_name, &info.major, &info.minor, &info.patch)) {
        // Fallback: AMD packs the SDK version into the low 32 bits of the
        // provider id as (major << 22) | (minor << 12) | patch.
        const uint32_t packed = static_cast<uint32_t>(version_id & 0xFFFFFFFFull);
        info.major = (packed >> 22) & 0x3FF;
        info.minor = (packed >> 12) & 0x3FF;
        info.patch = packed & 0xFFF;
    }
    info.generation = GenerationFromMajor(info.major);
    return info;
}

void SortProvidersNewestFirst(std::vector<ProviderInfo>& providers) {
    std::stable_sort(providers.begin(), providers.end(),
                     [](const ProviderInfo& lhs, const ProviderInfo& rhs) {
                         return std::tie(rhs.major, rhs.minor, rhs.patch) <
                                std::tie(lhs.major, lhs.minor, lhs.patch);
                     });
}

ProviderSelection SelectProvider(const std::vector<ProviderInfo>& available,
                                 ProviderRequest request) {
    ProviderSelection result;
    if (available.empty()) {
        result.reason = "the FidelityFX runtime reported no providers for this device";
        return result;
    }

    std::vector<ProviderInfo> sorted = available;
    SortProvidersNewestFirst(sorted);

    const auto pick_generation = [&sorted](Generation wanted) -> const ProviderInfo* {
        for (const ProviderInfo& candidate : sorted) {
            if (candidate.generation == wanted) return &candidate;
        }
        return nullptr;
    };

    if (request == ProviderRequest::kAuto) {
        const ProviderInfo* best = &sorted.front();
        for (const ProviderInfo& candidate : sorted) {
            if (GenerationRank(candidate.generation) > GenerationRank(best->generation)) {
                best = &candidate;
            }
        }
        result.found = true;
        result.fell_back = true;
        result.provider = *best;
        result.reason = std::string("auto-selected ") + ToString(best->generation) + " " +
                        best->version_name + " (newest provider available on this device)";
        return result;
    }

    const Generation wanted =
        request == ProviderRequest::kFsr4 ? Generation::kFsr4 : Generation::kFsr3;
    if (const ProviderInfo* match = pick_generation(wanted)) {
        result.found = true;
        result.provider = *match;
        result.reason = std::string("selected ") + ToString(wanted) + " " + match->version_name;
        return result;
    }

    result.reason = std::string(ToString(wanted)) +
                    " is not available on this GPU/driver; the FidelityFX runtime did not "
                    "report a matching provider";
    return result;
}

}  // namespace bfsr::fsr
