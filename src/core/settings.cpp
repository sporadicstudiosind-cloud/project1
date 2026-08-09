#include "core/settings.h"

#include <algorithm>
#include <cctype>

namespace bfsr {
namespace {

std::string Lower(std::string text) {
    std::transform(text.begin(), text.end(), text.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return text;
}

void Warn(std::string* warnings, const std::string& line) {
    if (warnings == nullptr) return;
    if (!warnings->empty()) *warnings += "\n";
    *warnings += line;
}

template <typename T>
T ClampReport(T value, T low, T high, const char* name, std::string* warnings) {
    if (value < low) {
        Warn(warnings, std::string(name) + " below minimum, clamped to " + std::to_string(low));
        return low;
    }
    if (value > high) {
        Warn(warnings, std::string(name) + " above maximum, clamped to " + std::to_string(high));
        return high;
    }
    return value;
}

bool ReadBool(const json::Value& parent, const char* key, bool fallback) {
    return parent.Contains(key) ? parent[key].AsBool(fallback) : fallback;
}

float ReadFloat(const json::Value& parent, const char* key, float fallback) {
    return parent.Contains(key) ? static_cast<float>(parent[key].AsNumber(fallback)) : fallback;
}

uint32_t ReadUint(const json::Value& parent, const char* key, uint32_t fallback) {
    if (!parent.Contains(key)) return fallback;
    const double raw = parent[key].AsNumber(static_cast<double>(fallback));
    if (raw < 0.0) return 0;
    return static_cast<uint32_t>(raw);
}

std::string ReadString(const json::Value& parent, const char* key, const std::string& fallback) {
    return parent.Contains(key) ? parent[key].AsString(fallback) : fallback;
}

}  // namespace

const char* ToString(UpscalerSelection value) noexcept {
    switch (value) {
        case UpscalerSelection::kOff: return "off";
        case UpscalerSelection::kAuto: return "auto";
        case UpscalerSelection::kFsr3: return "fsr3";
        case UpscalerSelection::kFsr4: return "fsr4";
    }
    return "off";
}

const char* ToString(QualityMode value) noexcept {
    switch (value) {
        case QualityMode::kNativeAA: return "native";
        case QualityMode::kQuality: return "quality";
        case QualityMode::kBalanced: return "balanced";
        case QualityMode::kPerformance: return "performance";
        case QualityMode::kUltraPerformance: return "ultra_performance";
    }
    return "quality";
}

const char* ToString(FrameGenSelection value) noexcept {
    switch (value) {
        case FrameGenSelection::kOff: return "off";
        case FrameGenSelection::kAuto: return "auto";
        case FrameGenSelection::kFsr3: return "fsr3";
        case FrameGenSelection::kFsr4: return "fsr4";
    }
    return "off";
}

const char* ToString(HdrMode value) noexcept {
    switch (value) {
        case HdrMode::kAuto: return "auto";
        case HdrMode::kForceOff: return "off";
        case HdrMode::kForceOn: return "on";
    }
    return "auto";
}

UpscalerSelection ParseUpscalerSelection(const std::string& text, UpscalerSelection fallback) {
    const std::string value = Lower(text);
    if (value == "off" || value == "disabled" || value == "none") return UpscalerSelection::kOff;
    if (value == "auto") return UpscalerSelection::kAuto;
    if (value == "fsr3" || value == "fsr3.1" || value == "fsr31") return UpscalerSelection::kFsr3;
    if (value == "fsr4" || value == "fsr4.x" || value == "fsr41") return UpscalerSelection::kFsr4;
    return fallback;
}

QualityMode ParseQualityMode(const std::string& text, QualityMode fallback) {
    const std::string value = Lower(text);
    if (value == "native" || value == "nativeaa" || value == "native_aa") return QualityMode::kNativeAA;
    if (value == "quality") return QualityMode::kQuality;
    if (value == "balanced") return QualityMode::kBalanced;
    if (value == "performance") return QualityMode::kPerformance;
    if (value == "ultra_performance" || value == "ultraperformance" || value == "ultra")
        return QualityMode::kUltraPerformance;
    return fallback;
}

FrameGenSelection ParseFrameGenSelection(const std::string& text, FrameGenSelection fallback) {
    const std::string value = Lower(text);
    if (value == "off" || value == "disabled" || value == "none") return FrameGenSelection::kOff;
    if (value == "auto") return FrameGenSelection::kAuto;
    if (value == "fsr3" || value == "fsr3fg" || value == "fsr3_fg") return FrameGenSelection::kFsr3;
    if (value == "fsr4" || value == "fsr4fg" || value == "fsr4_fg") return FrameGenSelection::kFsr4;
    return fallback;
}

HdrMode ParseHdrMode(const std::string& text, HdrMode fallback) {
    const std::string value = Lower(text);
    if (value == "auto") return HdrMode::kAuto;
    if (value == "off" || value == "false" || value == "sdr") return HdrMode::kForceOff;
    if (value == "on" || value == "true" || value == "hdr") return HdrMode::kForceOn;
    return fallback;
}

Settings Settings::FromJson(const json::Value& root, std::string* warnings) {
    Settings settings;
    if (!root.is_object()) {
        Warn(warnings, "configuration root is not an object; using defaults");
        return settings;
    }

    settings.enabled = ReadBool(root, "enabled", settings.enabled);
    settings.upscaler = ParseUpscalerSelection(ReadString(root, "upscaler", ""), settings.upscaler);
    settings.quality = ParseQualityMode(ReadString(root, "quality", ""), settings.quality);
    settings.hdr = ParseHdrMode(ReadString(root, "hdr", ""), settings.hdr);
    settings.view_space_to_meters =
        ReadFloat(root, "view_space_to_meters", settings.view_space_to_meters);

    const json::Value& output = root["output"];
    settings.output_width = ReadUint(output, "width", settings.output_width);
    settings.output_height = ReadUint(output, "height", settings.output_height);

    const json::Value& sharpening = root["sharpening"];
    settings.sharpening.enabled = ReadBool(sharpening, "enabled", settings.sharpening.enabled);
    settings.sharpening.strength = ReadFloat(sharpening, "strength", settings.sharpening.strength);

    const json::Value& fg = root["frame_generation"];
    settings.frame_generation.selection =
        ParseFrameGenSelection(ReadString(fg, "mode", ""), settings.frame_generation.selection);
    settings.frame_generation.async_compute =
        ReadBool(fg, "async_compute", settings.frame_generation.async_compute);
    settings.frame_generation.only_present_generated =
        ReadBool(fg, "only_present_generated", settings.frame_generation.only_present_generated);

    const json::Value& pacing = fg["pacing"];
    settings.frame_generation.pacing_safety_margin_ms =
        ReadFloat(pacing, "safety_margin_ms", settings.frame_generation.pacing_safety_margin_ms);
    settings.frame_generation.pacing_variance_factor =
        ReadFloat(pacing, "variance_factor", settings.frame_generation.pacing_variance_factor);
    settings.frame_generation.pacing_allow_hybrid_spin =
        ReadBool(pacing, "allow_hybrid_spin", settings.frame_generation.pacing_allow_hybrid_spin);
    settings.frame_generation.pacing_hybrid_spin_time =
        ReadUint(pacing, "hybrid_spin_time", settings.frame_generation.pacing_hybrid_spin_time);
    settings.frame_generation.pacing_wait_for_single_object_on_fence = ReadBool(
        pacing, "wait_for_single_object_on_fence",
        settings.frame_generation.pacing_wait_for_single_object_on_fence);

    const json::Value& depth = root["depth"];
    settings.depth.inverted = ReadBool(depth, "inverted", settings.depth.inverted);
    settings.depth.infinite_far_plane =
        ReadBool(depth, "infinite_far_plane", settings.depth.infinite_far_plane);

    const json::Value& tuning = root["tuning"];
    settings.tuning.enabled = ReadBool(tuning, "enabled", settings.tuning.enabled);
    settings.tuning.velocity_factor =
        ReadFloat(tuning, "velocity_factor", settings.tuning.velocity_factor);
    settings.tuning.reactiveness_scale =
        ReadFloat(tuning, "reactiveness_scale", settings.tuning.reactiveness_scale);
    settings.tuning.shading_change_scale =
        ReadFloat(tuning, "shading_change_scale", settings.tuning.shading_change_scale);
    settings.tuning.accumulation_added_per_frame = ReadFloat(
        tuning, "accumulation_added_per_frame", settings.tuning.accumulation_added_per_frame);
    settings.tuning.min_disocclusion_accumulation = ReadFloat(
        tuning, "min_disocclusion_accumulation", settings.tuning.min_disocclusion_accumulation);

    const json::Value& debug = root["debug"];
    settings.debug.overlay = ReadBool(debug, "overlay", settings.debug.overlay);
    settings.debug.upscaler_debug_view =
        ReadBool(debug, "upscaler_debug_view", settings.debug.upscaler_debug_view);
    settings.debug.fg_tear_lines = ReadBool(debug, "fg_tear_lines", settings.debug.fg_tear_lines);
    settings.debug.fg_reset_indicators =
        ReadBool(debug, "fg_reset_indicators", settings.debug.fg_reset_indicators);
    settings.debug.fg_pacing_lines =
        ReadBool(debug, "fg_pacing_lines", settings.debug.fg_pacing_lines);
    settings.debug.fg_debug_view = ReadBool(debug, "fg_debug_view", settings.debug.fg_debug_view);
    settings.debug.ffx_debug_checking =
        ReadBool(debug, "ffx_debug_checking", settings.debug.ffx_debug_checking);

    const json::Value& logging = root["logging"];
    settings.logging.level = ParseLogLevel(ReadString(logging, "level", ""), settings.logging.level);
    settings.logging.mirror_to_debugger =
        ReadBool(logging, "mirror_to_debugger", settings.logging.mirror_to_debugger);
    settings.logging.forward_ffx_messages =
        ReadBool(logging, "forward_ffx_messages", settings.logging.forward_ffx_messages);

    const json::Value& scene = root["scene_inputs"];
    settings.scene_inputs.enable_discovery =
        ReadBool(scene, "enable_discovery", settings.scene_inputs.enable_discovery);
    settings.scene_inputs.velocity_format_override =
        ReadString(scene, "velocity_format", settings.scene_inputs.velocity_format_override);
    settings.scene_inputs.depth_format_override =
        ReadString(scene, "depth_format", settings.scene_inputs.depth_format_override);
    settings.scene_inputs.motion_vectors_are_uv_space = ReadBool(
        scene, "motion_vectors_are_uv_space", settings.scene_inputs.motion_vectors_are_uv_space);

    settings.Validate(warnings);
    return settings;
}

void Settings::Validate(std::string* warnings) {
    sharpening.strength = ClampReport(sharpening.strength, 0.0f, 1.0f, "sharpening.strength", warnings);
    view_space_to_meters =
        ClampReport(view_space_to_meters, 1e-4f, 1e4f, "view_space_to_meters", warnings);

    frame_generation.pacing_safety_margin_ms = ClampReport(
        frame_generation.pacing_safety_margin_ms, 0.0f, 10.0f,
        "frame_generation.pacing.safety_margin_ms", warnings);
    frame_generation.pacing_variance_factor = ClampReport(
        frame_generation.pacing_variance_factor, 0.0f, 1.0f,
        "frame_generation.pacing.variance_factor", warnings);
    frame_generation.pacing_hybrid_spin_time = ClampReport<uint32_t>(
        frame_generation.pacing_hybrid_spin_time, 2u, 1000u,
        "frame_generation.pacing.hybrid_spin_time", warnings);

    // AMD's documented ranges for the upscaler tuning keys.
    tuning.velocity_factor =
        ClampReport(tuning.velocity_factor, 0.0f, 1.0f, "tuning.velocity_factor", warnings);
    tuning.reactiveness_scale =
        ClampReport(tuning.reactiveness_scale, 0.0f, 100.0f, "tuning.reactiveness_scale", warnings);
    tuning.shading_change_scale = ClampReport(tuning.shading_change_scale, 0.0f, 100.0f,
                                              "tuning.shading_change_scale", warnings);
    tuning.accumulation_added_per_frame =
        ClampReport(tuning.accumulation_added_per_frame, 0.0f, 1.0f,
                    "tuning.accumulation_added_per_frame", warnings);
    tuning.min_disocclusion_accumulation =
        ClampReport(tuning.min_disocclusion_accumulation, -1.0f, 1.0f,
                    "tuning.min_disocclusion_accumulation", warnings);

    // A partially specified output resolution is meaningless; drop both halves
    // rather than inventing the missing one.
    if ((output_width == 0) != (output_height == 0)) {
        Warn(warnings, "output.width and output.height must both be set; ignoring both");
        output_width = 0;
        output_height = 0;
    }
    if (output_width != 0 && (output_width < 320 || output_height < 240 ||
                              output_width > 16384 || output_height > 16384)) {
        Warn(warnings, "output resolution outside [320x240, 16384x16384]; ignoring override");
        output_width = 0;
        output_height = 0;
    }

    // Frame generation without upscaling is legal (FSR FG can interpolate a
    // natively rendered frame), but frame generation with the whole mod
    // disabled is not.
    if (!enabled && (upscaler != UpscalerSelection::kOff ||
                     frame_generation.selection != FrameGenSelection::kOff)) {
        Warn(warnings, "enabled=false overrides upscaler and frame_generation selections");
    }
}

json::Value Settings::ToJson() const {
    json::Value root = json::Value::MakeObject();
    root.Set("enabled", enabled);
    root.Set("upscaler", ToString(upscaler));
    root.Set("quality", ToString(quality));
    root.Set("hdr", ToString(hdr));
    root.Set("view_space_to_meters", view_space_to_meters);

    json::Value output = json::Value::MakeObject();
    output.Set("width", static_cast<double>(output_width));
    output.Set("height", static_cast<double>(output_height));
    root.Set("output", output);

    json::Value sharpen = json::Value::MakeObject();
    sharpen.Set("enabled", sharpening.enabled);
    sharpen.Set("strength", sharpening.strength);
    root.Set("sharpening", sharpen);

    json::Value pacing = json::Value::MakeObject();
    pacing.Set("safety_margin_ms", frame_generation.pacing_safety_margin_ms);
    pacing.Set("variance_factor", frame_generation.pacing_variance_factor);
    pacing.Set("allow_hybrid_spin", frame_generation.pacing_allow_hybrid_spin);
    pacing.Set("hybrid_spin_time", static_cast<double>(frame_generation.pacing_hybrid_spin_time));
    pacing.Set("wait_for_single_object_on_fence",
               frame_generation.pacing_wait_for_single_object_on_fence);

    json::Value fg = json::Value::MakeObject();
    fg.Set("mode", ToString(frame_generation.selection));
    fg.Set("async_compute", frame_generation.async_compute);
    fg.Set("only_present_generated", frame_generation.only_present_generated);
    fg.Set("pacing", pacing);
    root.Set("frame_generation", fg);

    json::Value depth_json = json::Value::MakeObject();
    depth_json.Set("inverted", depth.inverted);
    depth_json.Set("infinite_far_plane", depth.infinite_far_plane);
    root.Set("depth", depth_json);

    json::Value tuning_json = json::Value::MakeObject();
    tuning_json.Set("enabled", tuning.enabled);
    tuning_json.Set("velocity_factor", tuning.velocity_factor);
    tuning_json.Set("reactiveness_scale", tuning.reactiveness_scale);
    tuning_json.Set("shading_change_scale", tuning.shading_change_scale);
    tuning_json.Set("accumulation_added_per_frame", tuning.accumulation_added_per_frame);
    tuning_json.Set("min_disocclusion_accumulation", tuning.min_disocclusion_accumulation);
    root.Set("tuning", tuning_json);

    json::Value debug_json = json::Value::MakeObject();
    debug_json.Set("overlay", debug.overlay);
    debug_json.Set("upscaler_debug_view", debug.upscaler_debug_view);
    debug_json.Set("fg_tear_lines", debug.fg_tear_lines);
    debug_json.Set("fg_reset_indicators", debug.fg_reset_indicators);
    debug_json.Set("fg_pacing_lines", debug.fg_pacing_lines);
    debug_json.Set("fg_debug_view", debug.fg_debug_view);
    debug_json.Set("ffx_debug_checking", debug.ffx_debug_checking);
    root.Set("debug", debug_json);

    json::Value logging_json = json::Value::MakeObject();
    logging_json.Set("level", ToString(logging.level));
    logging_json.Set("mirror_to_debugger", logging.mirror_to_debugger);
    logging_json.Set("forward_ffx_messages", logging.forward_ffx_messages);
    root.Set("logging", logging_json);

    json::Value scene = json::Value::MakeObject();
    scene.Set("enable_discovery", scene_inputs.enable_discovery);
    scene.Set("velocity_format", scene_inputs.velocity_format_override);
    scene.Set("depth_format", scene_inputs.depth_format_override);
    scene.Set("motion_vectors_are_uv_space", scene_inputs.motion_vectors_are_uv_space);
    root.Set("scene_inputs", scene);

    return root;
}

Settings LoadSettingsOrDefaults(const std::string& path, std::string* warnings) {
    Result<json::Value> parsed = json::ParseFile(path);
    if (!parsed) {
        Warn(warnings, "using defaults (" + parsed.error().Describe() + ")");
        Settings defaults;
        defaults.Validate(nullptr);
        return defaults;
    }
    return Settings::FromJson(parsed.value(), warnings);
}

}  // namespace bfsr
