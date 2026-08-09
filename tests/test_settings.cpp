#include "core/settings.h"
#include "test_support.h"

using namespace bfsr;

namespace {
Settings ParseSettings(const char* text, std::string* warnings = nullptr) {
    const auto parsed = json::Parse(text);
    CHECK(parsed.ok());
    std::string local;
    return Settings::FromJson(parsed.value(), warnings != nullptr ? warnings : &local);
}
}  // namespace

BFSR_TEST(SettingsDefaultsAreSafe) {
    const Settings defaults;
    CHECK(defaults.enabled);
    CHECK_EQ(defaults.upscaler, UpscalerSelection::kAuto);
    CHECK_EQ(defaults.quality, QualityMode::kQuality);
    // Frame generation defaults off: it changes presentation timing, so it is
    // opt-in rather than something a fresh install turns on silently.
    CHECK_EQ(defaults.frame_generation.selection, FrameGenSelection::kOff);
    CHECK_EQ(defaults.hdr, HdrMode::kAuto);
}

BFSR_TEST(SettingsParseEnums) {
    const Settings settings = ParseSettings(R"({
        "upscaler": "FSR4", "quality": "ultra_performance",
        "hdr": "off", "frame_generation": {"mode": "fsr3"},
        "logging": {"level": "trace"}
    })");
    CHECK_EQ(settings.upscaler, UpscalerSelection::kFsr4);
    CHECK_EQ(settings.quality, QualityMode::kUltraPerformance);
    CHECK_EQ(settings.hdr, HdrMode::kForceOff);
    CHECK_EQ(settings.frame_generation.selection, FrameGenSelection::kFsr3);
    CHECK_EQ(settings.logging.level, LogLevel::kTrace);
}

BFSR_TEST(SettingsUnknownEnumFallsBackToDefault) {
    const Settings settings = ParseSettings(R"({"upscaler": "dlss", "quality": "cinematic"})");
    CHECK_EQ(settings.upscaler, UpscalerSelection::kAuto);
    CHECK_EQ(settings.quality, QualityMode::kQuality);
}

BFSR_TEST(SettingsClampOutOfRangeValues) {
    std::string warnings;
    const Settings settings = ParseSettings(R"({
        "sharpening": {"enabled": true, "strength": 9.0},
        "tuning": {"enabled": true, "velocity_factor": -3.0,
                   "min_disocclusion_accumulation": -50.0},
        "frame_generation": {"pacing": {"variance_factor": 4.0, "hybrid_spin_time": 0}}
    })", &warnings);
    CHECK_NEAR(settings.sharpening.strength, 1.0, 1e-6);
    CHECK_NEAR(settings.tuning.velocity_factor, 0.0, 1e-6);
    CHECK_NEAR(settings.tuning.min_disocclusion_accumulation, -1.0, 1e-6);
    CHECK_NEAR(settings.frame_generation.pacing_variance_factor, 1.0, 1e-6);
    CHECK_EQ(settings.frame_generation.pacing_hybrid_spin_time, uint32_t{2});
    CHECK(!warnings.empty());
}

BFSR_TEST(SettingsRejectHalfSpecifiedOutputResolution) {
    std::string warnings;
    const Settings settings = ParseSettings(R"({"output": {"width": 3840}})", &warnings);
    CHECK_EQ(settings.output_width, uint32_t{0});
    CHECK_EQ(settings.output_height, uint32_t{0});
    CHECK(!warnings.empty());
}

BFSR_TEST(SettingsRejectAbsurdOutputResolution) {
    std::string warnings;
    const Settings settings =
        ParseSettings(R"({"output": {"width": 99999, "height": 99999}})", &warnings);
    CHECK_EQ(settings.output_width, uint32_t{0});
}

BFSR_TEST(SettingsSurviveWrongTypes) {
    // A hand-edited file with strings where numbers belong must not take the
    // renderer down; every field falls back to its default.
    std::string warnings;
    const Settings settings = ParseSettings(R"({
        "enabled": "yes please", "sharpening": {"strength": "high"},
        "output": "1920x1080", "debug": 12
    })", &warnings);
    CHECK(settings.enabled);
    CHECK_NEAR(settings.sharpening.strength, 0.5, 1e-6);
    CHECK_EQ(settings.output_width, uint32_t{0});
}

BFSR_TEST(SettingsRoundTripThroughJson) {
    Settings original;
    original.upscaler = UpscalerSelection::kFsr4;
    original.quality = QualityMode::kBalanced;
    original.sharpening.enabled = true;
    original.sharpening.strength = 0.25f;
    original.frame_generation.selection = FrameGenSelection::kFsr3;
    original.frame_generation.async_compute = false;
    original.depth.inverted = true;
    original.logging.level = LogLevel::kDebug;
    original.output_width = 3840;
    original.output_height = 2160;

    std::string warnings;
    const auto reparsed = json::Parse(original.ToJson().Serialise());
    CHECK(reparsed.ok());
    const Settings restored = Settings::FromJson(reparsed.value(), &warnings);

    CHECK_EQ(restored.upscaler, original.upscaler);
    CHECK_EQ(restored.quality, original.quality);
    CHECK_EQ(restored.sharpening.enabled, original.sharpening.enabled);
    CHECK_NEAR(restored.sharpening.strength, original.sharpening.strength, 1e-6);
    CHECK_EQ(restored.frame_generation.selection, original.frame_generation.selection);
    CHECK_EQ(restored.frame_generation.async_compute, original.frame_generation.async_compute);
    CHECK_EQ(restored.depth.inverted, original.depth.inverted);
    CHECK_EQ(restored.logging.level, original.logging.level);
    CHECK_EQ(restored.output_width, original.output_width);
    CHECK(warnings.empty());
}

BFSR_TEST(SettingsMissingFileYieldsDefaults) {
    std::string warnings;
    const Settings settings =
        LoadSettingsOrDefaults("/nonexistent/beamng-fsr/config.json", &warnings);
    CHECK(settings.enabled);
    CHECK(!warnings.empty());
}
