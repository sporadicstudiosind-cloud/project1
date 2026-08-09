#include "fsr/provider.h"
#include "test_support.h"

using namespace bfsr::fsr;

namespace {
ProviderInfo Named(const char* name, uint64_t id = 0) {
    return MakeProviderInfo(id, name);
}
}  // namespace

BFSR_TEST(ProviderParsesDottedVersionName) {
    // AMD builds provider names with a stringify macro over the version
    // numbers, so they arrive as a bare "major.minor.patch".
    const ProviderInfo info = Named("3.1.5");
    CHECK_EQ(info.major, uint32_t{3});
    CHECK_EQ(info.minor, uint32_t{1});
    CHECK_EQ(info.patch, uint32_t{5});
    CHECK_EQ(info.generation, Generation::kFsr3);

    const ProviderInfo fsr4 = Named("4.1.1");
    CHECK_EQ(fsr4.generation, Generation::kFsr4);
    const ProviderInfo fsr2 = Named("2.3.4");
    CHECK_EQ(fsr2.generation, Generation::kFsr2);
}

BFSR_TEST(ProviderFallsBackToPackedVersionId) {
    // (major << 22) | (minor << 12) | patch, AMD's FFX_SDK_MAKE_VERSION.
    const uint64_t packed = (uint64_t{0xF5A5CA1E} << 32) | (4u << 22) | (1u << 12) | 1u;
    const ProviderInfo info = MakeProviderInfo(packed, "");
    CHECK_EQ(info.major, uint32_t{4});
    CHECK_EQ(info.minor, uint32_t{1});
    CHECK_EQ(info.patch, uint32_t{1});
    CHECK_EQ(info.generation, Generation::kFsr4);
}

BFSR_TEST(ProviderRejectsNonVersionNames) {
    // A name like "FSR 3.1.5" is not a bare triple; the id must decide.
    const uint64_t packed = (3u << 22) | (1u << 12) | 5u;
    const ProviderInfo info = MakeProviderInfo(packed, "FSR 3.1.5");
    CHECK_EQ(info.generation, Generation::kFsr3);
    CHECK_EQ(info.minor, uint32_t{1});
}

BFSR_TEST(ProviderSortsNewestFirst) {
    std::vector<ProviderInfo> providers = {Named("3.1.4"), Named("4.1.1"), Named("3.1.5")};
    SortProvidersNewestFirst(providers);
    CHECK_STR_EQ(providers[0].version_name, "4.1.1");
    CHECK_STR_EQ(providers[1].version_name, "3.1.5");
    CHECK_STR_EQ(providers[2].version_name, "3.1.4");
}

BFSR_TEST(ProviderAutoPicksNewestGeneration) {
    const std::vector<ProviderInfo> providers = {Named("3.1.5"), Named("4.1.1"), Named("2.3.4")};
    const ProviderSelection selection = SelectProvider(providers, ProviderRequest::kAuto);
    CHECK(selection.found);
    CHECK_EQ(selection.provider.generation, Generation::kFsr4);
}

BFSR_TEST(ProviderAutoFallsBackWhenOnlyFsr3Present) {
    const std::vector<ProviderInfo> providers = {Named("3.1.4"), Named("3.1.5")};
    const ProviderSelection selection = SelectProvider(providers, ProviderRequest::kAuto);
    CHECK(selection.found);
    CHECK_EQ(selection.provider.generation, Generation::kFsr3);
    CHECK_STR_EQ(selection.provider.version_name, "3.1.5");
}

BFSR_TEST(ProviderExplicitRequestNeverSilentlySubstitutes) {
    // Asking for FSR 4 on a machine that only offers FSR 3 must fail loudly.
    // Quietly running FSR 3 would make the version selector a lie.
    const std::vector<ProviderInfo> providers = {Named("3.1.5")};
    const ProviderSelection selection = SelectProvider(providers, ProviderRequest::kFsr4);
    CHECK(!selection.found);
    CHECK(selection.reason.find("fsr4") != std::string::npos);
}

BFSR_TEST(ProviderExplicitRequestPicksExactGeneration) {
    const std::vector<ProviderInfo> providers = {Named("4.1.1"), Named("3.1.5")};
    const ProviderSelection selection = SelectProvider(providers, ProviderRequest::kFsr3);
    CHECK(selection.found);
    CHECK_EQ(selection.provider.generation, Generation::kFsr3);
}

BFSR_TEST(ProviderEmptyListIsHandled) {
    const ProviderSelection selection = SelectProvider({}, ProviderRequest::kAuto);
    CHECK(!selection.found);
    CHECK(!selection.reason.empty());
}
