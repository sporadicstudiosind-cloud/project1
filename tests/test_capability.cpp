#include "hardware/capability.h"
#include "test_support.h"

using namespace bfsr;
using namespace bfsr::hw;

namespace {

GpuInfo Radeon9070() {
    GpuInfo gpu;
    gpu.vendor = Vendor::kAmd;
    gpu.vendor_id = kVendorIdAmd;
    gpu.description = "AMD Radeon RX 9070 XT";
    gpu.dedicated_video_memory = 16ull * 1024 * 1024 * 1024;
    return gpu;
}

GpuInfo GeForce() {
    GpuInfo gpu;
    gpu.vendor = Vendor::kNvidia;
    gpu.vendor_id = kVendorIdNvidia;
    gpu.description = "NVIDIA GeForce RTX 4070";
    gpu.dedicated_video_memory = 12ull * 1024 * 1024 * 1024;
    return gpu;
}

RendererInfo GoodD3d12() {
    RendererInfo renderer;
    renderer.d3d12 = true;
    renderer.feature_level = 0xc000;
    renderer.shader_model = 0x66;
    renderer.wave_ops = true;
    renderer.native_16bit_ops = true;
    return renderer;
}

fsr::ProviderInfo Provider(const char* name) { return fsr::MakeProviderInfo(0, name); }

}  // namespace

BFSR_TEST(CapabilityRejectsNonD3d12Renderer) {
    RendererInfo renderer = GoodD3d12();
    renderer.d3d12 = false;
    const CapabilityMatrix matrix =
        BuildCapabilityMatrix(Radeon9070(), renderer, {Provider("3.1.5")}, {Provider("3.1.6")});
    CHECK(!matrix.renderer.usable());
    CHECK(!matrix.AnyUpscalingUsable());
    CHECK(!matrix.AnyFrameGenerationUsable());
    // The message has to tell the user what to actually do.
    CHECK(matrix.renderer.reason.find("d3d12") != std::string::npos);
}

BFSR_TEST(CapabilityRejectsSoftwareAdapter) {
    GpuInfo warp;
    warp.vendor = Vendor::kMicrosoft;
    warp.vendor_id = kVendorIdMicrosoft;
    warp.software_adapter = true;
    const CapabilityMatrix matrix =
        BuildCapabilityMatrix(warp, GoodD3d12(), {Provider("3.1.5")}, {});
    CHECK(!matrix.renderer.usable());
}

BFSR_TEST(CapabilityRejectsInsufficientShaderModel) {
    RendererInfo renderer = GoodD3d12();
    renderer.shader_model = 0x51;
    const CapabilityMatrix matrix =
        BuildCapabilityMatrix(Radeon9070(), renderer, {Provider("3.1.5")}, {});
    CHECK(!matrix.renderer.usable());
}

BFSR_TEST(CapabilityRejectsMissingWaveOps) {
    RendererInfo renderer = GoodD3d12();
    renderer.wave_ops = false;
    const CapabilityMatrix matrix =
        BuildCapabilityMatrix(Radeon9070(), renderer, {Provider("3.1.5")}, {});
    CHECK(!matrix.renderer.usable());
}

BFSR_TEST(CapabilityFsr4NeedsProviderNotJustAnAmdBadge) {
    // The point of the matrix: an AMD GPU is not by itself evidence of FSR 4.
    const CapabilityMatrix matrix =
        BuildCapabilityMatrix(Radeon9070(), GoodD3d12(), {Provider("3.1.5")}, {Provider("3.1.6")});
    CHECK_EQ(matrix.upscaling_fsr3.level, SupportLevel::kSupported);
    CHECK_EQ(matrix.upscaling_fsr4.level, SupportLevel::kUnsupported);
    CHECK(matrix.upscaling_fsr4.reason.find("RDNA 4") != std::string::npos);
}

BFSR_TEST(CapabilityFsr4SupportedWhenProviderPresent) {
    const CapabilityMatrix matrix = BuildCapabilityMatrix(
        Radeon9070(), GoodD3d12(), {Provider("4.1.1"), Provider("3.1.5")}, {Provider("4.0.1")});
    CHECK_EQ(matrix.upscaling_fsr4.level, SupportLevel::kSupported);
    CHECK_EQ(matrix.frame_generation_fsr4.level, SupportLevel::kSupported);
}

BFSR_TEST(CapabilityFsr3RunsOnNvidiaAndFgIsMarkedExperimental) {
    const CapabilityMatrix matrix =
        BuildCapabilityMatrix(GeForce(), GoodD3d12(), {Provider("3.1.5")}, {Provider("3.1.6")});
    CHECK_EQ(matrix.upscaling_fsr3.level, SupportLevel::kSupported);
    CHECK_EQ(matrix.upscaling_fsr4.level, SupportLevel::kUnsupported);
    CHECK_EQ(matrix.frame_generation_fsr3.level, SupportLevel::kExperimental);
}

BFSR_TEST(CapabilityReportsMissingSdkClearly) {
    const CapabilityMatrix matrix = BuildCapabilityMatrix(Radeon9070(), GoodD3d12(), {}, {});
    CHECK_EQ(matrix.upscaling_fsr3.level, SupportLevel::kUnsupported);
    CHECK(matrix.upscaling_fsr3.reason.find("amd_fidelityfx_upscaler_dx12.dll") !=
          std::string::npos);
    CHECK(matrix.frame_generation_fsr3.reason.find("amd_fidelityfx_framegeneration_dx12.dll") !=
          std::string::npos);
}

BFSR_TEST(CapabilityHdrIsExperimentalNotAssumed) {
    RendererInfo renderer = GoodD3d12();
    renderer.hdr_output = true;
    const CapabilityMatrix matrix =
        BuildCapabilityMatrix(Radeon9070(), renderer, {Provider("3.1.5")}, {});
    CHECK_EQ(matrix.hdr.level, SupportLevel::kExperimental);

    renderer.hdr_output = false;
    const CapabilityMatrix sdr =
        BuildCapabilityMatrix(Radeon9070(), renderer, {Provider("3.1.5")}, {});
    CHECK_EQ(sdr.hdr.level, SupportLevel::kUnsupported);
}

BFSR_TEST(AutoPrefersFsr4WhenAvailable) {
    const CapabilityMatrix matrix = BuildCapabilityMatrix(
        Radeon9070(), GoodD3d12(), {Provider("4.1.1"), Provider("3.1.5")},
        {Provider("4.0.1"), Provider("3.1.6")});
    const AutoDecision decision = DecideAuto(matrix, true, true);
    CHECK(decision.enable_upscaling);
    CHECK_EQ(decision.upscaler_request, fsr::ProviderRequest::kFsr4);
    CHECK(decision.enable_frame_generation);
    CHECK_EQ(decision.frame_generation_request, fsr::ProviderRequest::kFsr4);
}

BFSR_TEST(AutoFallsBackToFsr3) {
    const CapabilityMatrix matrix =
        BuildCapabilityMatrix(GeForce(), GoodD3d12(), {Provider("3.1.5")}, {Provider("3.1.6")});
    const AutoDecision decision = DecideAuto(matrix, true, true);
    CHECK(decision.enable_upscaling);
    CHECK_EQ(decision.upscaler_request, fsr::ProviderRequest::kFsr3);
    CHECK(decision.enable_frame_generation);
    CHECK(decision.explanation.find("experimental") != std::string::npos);
}

BFSR_TEST(AutoDisablesEverythingOnUnusableRenderer) {
    RendererInfo renderer = GoodD3d12();
    renderer.d3d12 = false;
    const CapabilityMatrix matrix =
        BuildCapabilityMatrix(Radeon9070(), renderer, {Provider("4.1.1")}, {Provider("4.0.1")});
    const AutoDecision decision = DecideAuto(matrix, true, true);
    CHECK(!decision.enable_upscaling);
    CHECK(!decision.enable_frame_generation);
}

BFSR_TEST(AutoRespectsUserOptOut) {
    const CapabilityMatrix matrix = BuildCapabilityMatrix(
        Radeon9070(), GoodD3d12(), {Provider("4.1.1")}, {Provider("4.0.1")});
    const AutoDecision decision = DecideAuto(matrix, false, false);
    CHECK(!decision.enable_upscaling);
    CHECK(!decision.enable_frame_generation);
}
