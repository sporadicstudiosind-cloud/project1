#include "fsr/quality.h"

#include <cmath>

namespace bfsr::fsr {

uint32_t ToFfxQualityMode(QualityMode mode) {
    switch (mode) {
        case QualityMode::kNativeAA: return ffx::kQualityModeNativeAa;
        case QualityMode::kQuality: return ffx::kQualityModeQuality;
        case QualityMode::kBalanced: return ffx::kQualityModeBalanced;
        case QualityMode::kPerformance: return ffx::kQualityModePerformance;
        case QualityMode::kUltraPerformance: return ffx::kQualityModeUltraPerformance;
    }
    return ffx::kQualityModeQuality;
}

QualityMode FromFfxQualityMode(uint32_t mode) {
    switch (mode) {
        case ffx::kQualityModeNativeAa: return QualityMode::kNativeAA;
        case ffx::kQualityModeBalanced: return QualityMode::kBalanced;
        case ffx::kQualityModePerformance: return QualityMode::kPerformance;
        case ffx::kQualityModeUltraPerformance: return QualityMode::kUltraPerformance;
        case ffx::kQualityModeQuality:
        default: return QualityMode::kQuality;
    }
}

float UpscaleRatio(QualityMode mode) {
    switch (mode) {
        case QualityMode::kNativeAA: return 1.0f;
        case QualityMode::kQuality: return 1.5f;
        case QualityMode::kBalanced: return 1.7f;
        case QualityMode::kPerformance: return 2.0f;
        case QualityMode::kUltraPerformance: return 3.0f;
    }
    return 1.5f;
}

Extent RenderResolutionFor(QualityMode mode, Extent display) {
    if (!display.valid()) return Extent{};
    const float ratio = UpscaleRatio(mode);
    Extent render;
    render.width = static_cast<uint32_t>(static_cast<float>(display.width) / ratio);
    render.height = static_cast<uint32_t>(static_cast<float>(display.height) / ratio);
    return render;
}

int32_t JitterPhaseCount(uint32_t render_width, uint32_t display_width) {
    if (render_width == 0) return 0;
    const float base_phase_count = 8.0f;
    const float scale = static_cast<float>(display_width) / static_cast<float>(render_width);
    return static_cast<int32_t>(base_phase_count * std::pow(scale, 2.0f));
}

float Halton(int32_t index, int32_t base) {
    if (base <= 1) return 0.0f;
    float f = 1.0f;
    float result = 0.0f;
    for (int32_t current = index; current > 0;) {
        f /= static_cast<float>(base);
        result += f * static_cast<float>(current % base);
        current = static_cast<int32_t>(std::floor(static_cast<float>(current) /
                                                  static_cast<float>(base)));
    }
    return result;
}

void JitterOffset(int32_t index, int32_t phase_count, float* out_x, float* out_y) {
    if (phase_count <= 0 || index < 0) {
        if (out_x) *out_x = 0.0f;
        if (out_y) *out_y = 0.0f;
        return;
    }
    if (out_x) *out_x = Halton((index % phase_count) + 1, 2) - 0.5f;
    if (out_y) *out_y = Halton((index % phase_count) + 1, 3) - 0.5f;
}

Extent RecommendedGameResolution(QualityMode mode, Extent display) {
    return RenderResolutionFor(mode, display);
}

}  // namespace bfsr::fsr
