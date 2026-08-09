// beamng-fsr — description of the graphics device the game is running on.
#pragma once

#include <cstdint>
#include <string>

namespace bfsr::hw {

enum class Vendor { kUnknown, kAmd, kNvidia, kIntel, kMicrosoft };

const char* ToString(Vendor vendor) noexcept;

/// PCI vendor ids as reported by DXGI.
inline constexpr uint32_t kVendorIdAmd = 0x1002;
inline constexpr uint32_t kVendorIdNvidia = 0x10DE;
inline constexpr uint32_t kVendorIdIntel = 0x8086;
inline constexpr uint32_t kVendorIdMicrosoft = 0x1414;  ///< WARP / Basic Render Driver

Vendor VendorFromPciId(uint32_t vendor_id);

struct GpuInfo {
    Vendor vendor = Vendor::kUnknown;
    uint32_t vendor_id = 0;
    uint32_t device_id = 0;
    uint32_t revision = 0;
    std::string description;
    uint64_t dedicated_video_memory = 0;
    uint64_t shared_system_memory = 0;
    /// UMD version string, e.g. "32.0.12033.1030"; empty when unavailable.
    std::string driver_version;
    bool software_adapter = false;

    uint64_t dedicated_video_memory_mib() const {
        return dedicated_video_memory / (1024ull * 1024ull);
    }
};

/// Direct3D 12 device capabilities relevant to FSR.
struct RendererInfo {
    bool d3d12 = false;
    /// D3D_FEATURE_LEVEL as a raw value (0xb000 = 11_0, 0xc000 = 12_0, ...).
    uint32_t feature_level = 0;
    /// D3D_SHADER_MODEL as a raw value (0x60 = 6.0, 0x66 = 6.6, ...).
    uint32_t shader_model = 0;
    bool wave_ops = false;
    uint32_t wave_lane_count_min = 0;
    /// FP16 support; FSR's optimised paths use it heavily.
    bool native_16bit_ops = false;
    /// The swapchain's colour space says whether the output is HDR.
    bool hdr_output = false;
    uint32_t swapchain_ffx_format = 0;
};

}  // namespace bfsr::hw
