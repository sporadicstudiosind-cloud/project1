#include "fsr/quality.h"
#include "test_support.h"

using namespace bfsr;
using namespace bfsr::fsr;

BFSR_TEST(QualityRatiosMatchFsrSpecification) {
    CHECK_NEAR(UpscaleRatio(QualityMode::kNativeAA), 1.0f, 1e-6);
    CHECK_NEAR(UpscaleRatio(QualityMode::kQuality), 1.5f, 1e-6);
    CHECK_NEAR(UpscaleRatio(QualityMode::kBalanced), 1.7f, 1e-6);
    CHECK_NEAR(UpscaleRatio(QualityMode::kPerformance), 2.0f, 1e-6);
    CHECK_NEAR(UpscaleRatio(QualityMode::kUltraPerformance), 3.0f, 1e-6);
}

BFSR_TEST(QualityModesMapOntoTheFfxEnum) {
    CHECK_EQ(ToFfxQualityMode(QualityMode::kNativeAA), ffx::kQualityModeNativeAa);
    CHECK_EQ(ToFfxQualityMode(QualityMode::kUltraPerformance), ffx::kQualityModeUltraPerformance);
    CHECK_EQ(FromFfxQualityMode(ffx::kQualityModeBalanced), QualityMode::kBalanced);
}

BFSR_TEST(RenderResolutionMatchesFsrTruncatingDivide) {
    const Extent uhd{3840, 2160};
    CHECK_EQ(RenderResolutionFor(QualityMode::kNativeAA, uhd), (Extent{3840, 2160}));
    CHECK_EQ(RenderResolutionFor(QualityMode::kQuality, uhd), (Extent{2560, 1440}));
    CHECK_EQ(RenderResolutionFor(QualityMode::kPerformance, uhd), (Extent{1920, 1080}));
    CHECK_EQ(RenderResolutionFor(QualityMode::kUltraPerformance, uhd), (Extent{1280, 720}));

    const Extent fhd{1920, 1080};
    CHECK_EQ(RenderResolutionFor(QualityMode::kQuality, fhd), (Extent{1280, 720}));
    // 1.7 does not divide evenly; FSR truncates rather than rounds.
    CHECK_EQ(RenderResolutionFor(QualityMode::kBalanced, fhd), (Extent{1129, 635}));
}

BFSR_TEST(RenderResolutionHandlesDegenerateInput) {
    CHECK_EQ(RenderResolutionFor(QualityMode::kQuality, Extent{0, 0}), (Extent{0, 0}));
}

BFSR_TEST(JitterPhaseCountFollowsFsrFormula) {
    // 8 * (display/render)^2, truncated.
    CHECK_EQ(JitterPhaseCount(2560, 3840), 18);   // 8 * 1.5^2 = 18
    CHECK_EQ(JitterPhaseCount(1920, 3840), 32);   // 8 * 2^2  = 32
    CHECK_EQ(JitterPhaseCount(1280, 3840), 72);   // 8 * 3^2  = 72
    CHECK_EQ(JitterPhaseCount(3840, 3840), 8);    // native
    CHECK_EQ(JitterPhaseCount(0, 3840), 0);       // no divide by zero
}

BFSR_TEST(HaltonMatchesKnownTerms) {
    // Radical inverse: write the index in `base` and mirror the digits about
    // the radix point. 4 is "11" in base 3, so H(4,3) = 1/3 + 1/9 = 4/9.
    CHECK_NEAR(Halton(1, 2), 0.5, 1e-6);
    CHECK_NEAR(Halton(2, 2), 0.25, 1e-6);
    CHECK_NEAR(Halton(3, 2), 0.75, 1e-6);
    CHECK_NEAR(Halton(4, 2), 0.125, 1e-6);
    CHECK_NEAR(Halton(1, 3), 1.0 / 3.0, 1e-6);
    CHECK_NEAR(Halton(2, 3), 2.0 / 3.0, 1e-6);
    CHECK_NEAR(Halton(3, 3), 1.0 / 9.0, 1e-6);
    CHECK_NEAR(Halton(4, 3), 4.0 / 9.0, 1e-6);
    // Degenerate bases must not loop forever.
    CHECK_NEAR(Halton(5, 1), 0.0, 1e-9);
    CHECK_NEAR(Halton(0, 2), 0.0, 1e-9);
}

BFSR_TEST(JitterOffsetsStayWithinAPixel) {
    const int32_t phase_count = JitterPhaseCount(2560, 3840);
    for (int32_t index = 0; index < phase_count * 3; ++index) {
        float x = 0.0f;
        float y = 0.0f;
        JitterOffset(index, phase_count, &x, &y);
        CHECK(x >= -0.5f && x <= 0.5f);
        CHECK(y >= -0.5f && y <= 0.5f);
    }
}

BFSR_TEST(JitterSequenceRepeatsWithPhaseCount) {
    const int32_t phase_count = 18;
    float x0 = 0.0f, y0 = 0.0f, x1 = 0.0f, y1 = 0.0f;
    JitterOffset(5, phase_count, &x0, &y0);
    JitterOffset(5 + phase_count, phase_count, &x1, &y1);
    CHECK_NEAR(x0, x1, 1e-6);
    CHECK_NEAR(y0, y1, 1e-6);
}

BFSR_TEST(JitterOffsetIsSafeForDegenerateArguments) {
    float x = 1.0f, y = 1.0f;
    JitterOffset(0, 0, &x, &y);
    CHECK_NEAR(x, 0.0, 1e-9);
    CHECK_NEAR(y, 0.0, 1e-9);
    JitterOffset(-1, 8, &x, &y);
    CHECK_NEAR(x, 0.0, 1e-9);
}
