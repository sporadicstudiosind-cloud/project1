// beamng-fsr — FidelityFX provider enumeration and selection.
//
// The FidelityFX API exposes one "upscale" effect whose *implementation* is
// chosen by version override: querying FFX_API_QUERY_DESC_TYPE_GET_VERSIONS
// for the upscale create-desc returns every provider AMD's signed DLLs offer
// on the running device, and passing one of those ids back through
// ffxOverrideVersion selects it. FSR 3.1.x and FSR 4.x are therefore genuinely
// different runtimes selected through a documented mechanism, not a label.
//
// Version names come back as bare "major.minor.patch" strings (AMD builds them
// with a stringify macro over the provider's version numbers), so the
// generation is the major component.
#pragma once

#include <cstdint>
#include <string>
#include <vector>

namespace bfsr::fsr {

enum class Generation { kUnknown, kFsr2, kFsr3, kFsr4 };

const char* ToString(Generation generation) noexcept;

struct ProviderInfo {
    /// Opaque token to hand back through ffxOverrideVersion::versionId.
    uint64_t version_id = 0;
    /// Display string exactly as reported by the runtime.
    std::string version_name;
    uint32_t major = 0;
    uint32_t minor = 0;
    uint32_t patch = 0;
    Generation generation = Generation::kUnknown;

    bool operator==(const ProviderInfo& other) const {
        return version_id == other.version_id && version_name == other.version_name;
    }
};

/// Builds a ProviderInfo from what the runtime reported.
///
/// `version_name` is parsed first. If it is not a dotted triple, the low 32
/// bits of `version_id` are decoded using AMD's documented packing
/// ((major << 22) | (minor << 12) | patch) as a fallback.
ProviderInfo MakeProviderInfo(uint64_t version_id, const std::string& version_name);

/// What the user asked for, resolved against what the runtime actually offers.
enum class ProviderRequest { kAuto, kFsr3, kFsr4 };

struct ProviderSelection {
    bool found = false;
    ProviderInfo provider;
    /// True when the request was kAuto, or when the exact requested generation
    /// was unavailable and we fell back. `reason` explains either way.
    bool fell_back = false;
    std::string reason;
};

/// Picks a provider from `available`.
///
/// * kFsr4 / kFsr3 pick the newest provider of that generation. If none is
///   present the result reports `found == false` — we never silently run a
///   different generation than the user selected, because the whole point of
///   exposing the choice is that it means something.
/// * kAuto picks the newest generation available (FSR 4 over FSR 3 over
///   FSR 2), preferring the highest patch level within it.
///
/// Note that `available` is already device-filtered: AMD's loader only reports
/// providers that can actually run on the ID3D12Device passed to the query, so
/// FSR 4 simply does not appear on non-RDNA-4 hardware.
ProviderSelection SelectProvider(const std::vector<ProviderInfo>& available,
                                 ProviderRequest request);

/// Orders providers newest-first (generation, then major.minor.patch).
void SortProvidersNewestFirst(std::vector<ProviderInfo>& providers);

}  // namespace bfsr::fsr
