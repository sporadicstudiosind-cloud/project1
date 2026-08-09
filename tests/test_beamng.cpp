#include "beamng/bridge.h"
#include "beamng/version.h"
#include "test_support.h"

using namespace bfsr;
using namespace bfsr::beamng;

BFSR_TEST(VersionParsesCommonForms) {
    CHECK(ParseVersion("0.39.1.0").known);
    CHECK_EQ(ParseVersion("0.39.1.0").minor, uint32_t{39});
    CHECK_EQ(ParseVersion("0.39.1").patch, uint32_t{1});
    CHECK_EQ(ParseVersion("0.40").minor, uint32_t{40});
    CHECK_EQ(ParseVersion("0.40").patch, uint32_t{0});
}

BFSR_TEST(VersionRejectsNonVersions) {
    CHECK(!ParseVersion("").known);
    CHECK(!ParseVersion("latest").known);
    CHECK(!ParseVersion("0").known);
    CHECK(!ParseVersion(".39").known);
    CHECK(!ParseVersion("0..39").known);
    CHECK(!ParseVersion("0.39-beta").known);
    CHECK(!ParseVersion("1.2.3.4.5").known);
}

BFSR_TEST(VersionComparison) {
    CHECK(ParseVersion("0.39.0").AtLeast(0, 39));
    CHECK(ParseVersion("0.41.2").AtLeast(0, 39));
    CHECK(!ParseVersion("0.38.9").AtLeast(0, 39));
    CHECK(ParseVersion("1.0.0").AtLeast(0, 39));
}

BFSR_TEST(CompatibilityRequiresD3d12RegardlessOfVersion) {
    // Observed renderer beats version number in both directions.
    const CompatibilityVerdict modern_dx11 = CheckCompatibility(ParseVersion("0.41.0"), false);
    CHECK_EQ(modern_dx11.level, Compatibility::kUnsupported);
    CHECK(modern_dx11.message.find("-gfx d3d12") != std::string::npos);

    const CompatibilityVerdict old_dx12 = CheckCompatibility(ParseVersion("0.37.0"), true);
    CHECK_EQ(old_dx12.level, Compatibility::kUnknown);
}

BFSR_TEST(CompatibilityAcceptsSupportedBuilds) {
    const CompatibilityVerdict verdict = CheckCompatibility(ParseVersion("0.39.1.0"), true);
    CHECK_EQ(verdict.level, Compatibility::kSupported);
}

BFSR_TEST(CompatibilityToleratesUnknownVersion) {
    Version unknown;
    const CompatibilityVerdict verdict = CheckCompatibility(unknown, true);
    CHECK_EQ(verdict.level, Compatibility::kUnknown);
}

BFSR_TEST(GameStateParsesValidCameraIntrinsics) {
    const auto parsed = json::Parse(R"({
        "beamng_version": "0.39.1.0",
        "renderer": "D3D12",
        "motion_vectors_enabled": true,
        "applies_jitter": false,
        "discontinuity_counter": 7,
        "camera": {"near": 0.1, "far": 4000.0, "fov_vertical_degrees": 60.0}
    })");
    CHECK(parsed.ok());
    const GameState state = ParseGameState(parsed.value());
    CHECK(state.valid);
    CHECK(state.has_camera_intrinsics);
    CHECK_NEAR(state.camera_near, 0.1, 1e-6);
    CHECK_NEAR(state.camera_fov_vertical_radians, 1.0471975, 1e-5);
    CHECK_EQ(state.discontinuity_counter, uint64_t{7});
    CHECK(state.engine_motion_vectors_enabled);
    CHECK(!state.engine_applies_jitter);
}

BFSR_TEST(GameStateRejectsImpossibleFrustum) {
    // A zero near plane or an inverted range would silently corrupt FSR's
    // depth reconstruction, so it is refused rather than passed along.
    const char* cases[] = {
        R"({"camera": {"near": 0.0, "far": 1000.0, "fov_vertical_degrees": 60.0}})",
        R"({"camera": {"near": 100.0, "far": 10.0, "fov_vertical_degrees": 60.0}})",
        R"({"camera": {"near": 0.1, "far": 1000.0, "fov_vertical_degrees": 0.0}})",
        R"({"camera": {"near": 0.1, "far": 1000.0, "fov_vertical_degrees": 200.0}})",
    };
    for (const char* text : cases) {
        const auto parsed = json::Parse(text);
        CHECK(parsed.ok());
        CHECK(!ParseGameState(parsed.value()).has_camera_intrinsics);
    }
}

BFSR_TEST(GameStateHandlesGarbage) {
    const auto parsed = json::Parse("[1,2,3]");
    CHECK(parsed.ok());
    CHECK(!ParseGameState(parsed.value()).valid);
}

BFSR_TEST(StatusJsonContainsWhatTheUiNeeds) {
    StatusReport report;
    report.mod_version = "0.1.0";
    report.active = true;
    report.beamng_version = "0.39.1.0";
    report.upscaler_state = "FSR 4.1.1 (quality)";
    report.frame_generation_state = "off";
    report.render_size = {2560, 1440};
    report.output_size = {3840, 2160};
    report.gpu.vendor = hw::Vendor::kAmd;
    report.gpu.description = "AMD Radeon RX 9070 XT";
    report.capabilities.upscaling_fsr4.level = hw::SupportLevel::kSupported;
    report.capabilities.upscaling_fsr4.reason = "available";
    report.warnings.push_back("jitter unavailable");

    const json::Value document = BuildStatusJson(report);
    const auto reparsed = json::Parse(document.Serialise());
    CHECK(reparsed.ok());
    const json::Value& root = reparsed.value();
    CHECK(root["active"].AsBool());
    CHECK_STR_EQ(root["gpu"]["description"].AsString(), "AMD Radeon RX 9070 XT");
    CHECK_STR_EQ(root["gpu"]["vendor"].AsString(), "AMD");
    CHECK_STR_EQ(root["runtime"]["upscaler"].AsString(), "FSR 4.1.1 (quality)");
    CHECK_NEAR(root["runtime"]["render_size"]["width"].AsNumber(), 2560.0, 1e-9);
    CHECK_STR_EQ(root["capabilities"]["upscaling_fsr4"]["level"].AsString(), "supported");
    CHECK_EQ(root["warnings"].AsArray().size(), size_t{1});
}
