#if defined(_WIN32)

#include "fsr/format_map.h"

#include "fsr/ffx_api_abi.h"

namespace bfsr::fsr {

uint32_t ToFfxSurfaceFormat(DXGI_FORMAT format) {
    switch (format) {
        case DXGI_FORMAT_R32G32B32A32_TYPELESS: return ffx::kFormatR32G32B32A32Typeless;
        case DXGI_FORMAT_R32G32B32A32_FLOAT: return ffx::kFormatR32G32B32A32Float;
        case DXGI_FORMAT_R32G32B32A32_UINT: return ffx::kFormatR32G32B32A32Uint;
        case DXGI_FORMAT_R16G16B16A16_TYPELESS: return ffx::kFormatR16G16B16A16Typeless;
        case DXGI_FORMAT_R16G16B16A16_FLOAT: return ffx::kFormatR16G16B16A16Float;
        case DXGI_FORMAT_R32G32_TYPELESS: return ffx::kFormatR32G32Typeless;
        case DXGI_FORMAT_R32G32_FLOAT: return ffx::kFormatR32G32Float;

        // Depth formats resolve to their colour-readable equivalents, exactly
        // as AMD's helper does.
        case DXGI_FORMAT_R32G8X24_TYPELESS:
        case DXGI_FORMAT_D32_FLOAT_S8X24_UINT:
        case DXGI_FORMAT_R32_FLOAT_X8X24_TYPELESS: return ffx::kFormatR32Float;
        case DXGI_FORMAT_R24G8_TYPELESS:
        case DXGI_FORMAT_D24_UNORM_S8_UINT:
        case DXGI_FORMAT_R24_UNORM_X8_TYPELESS: return ffx::kFormatR32Uint;
        case DXGI_FORMAT_X32_TYPELESS_G8X24_UINT:
        case DXGI_FORMAT_X24_TYPELESS_G8_UINT: return ffx::kFormatR8Uint;

        case DXGI_FORMAT_R10G10B10A2_TYPELESS: return ffx::kFormatR10G10B10A2Typeless;
        case DXGI_FORMAT_R10G10B10A2_UNORM: return ffx::kFormatR10G10B10A2Unorm;
        case DXGI_FORMAT_R11G11B10_FLOAT: return ffx::kFormatR11G11B10Float;

        case DXGI_FORMAT_R8G8B8A8_TYPELESS: return ffx::kFormatR8G8B8A8Typeless;
        case DXGI_FORMAT_R8G8B8A8_UNORM: return ffx::kFormatR8G8B8A8Unorm;
        case DXGI_FORMAT_R8G8B8A8_UNORM_SRGB: return ffx::kFormatR8G8B8A8Srgb;
        case DXGI_FORMAT_R8G8B8A8_SNORM: return ffx::kFormatR8G8B8A8Snorm;
        case DXGI_FORMAT_B8G8R8A8_TYPELESS: return ffx::kFormatB8G8R8A8Typeless;
        case DXGI_FORMAT_B8G8R8A8_UNORM: return ffx::kFormatB8G8R8A8Unorm;
        case DXGI_FORMAT_B8G8R8A8_UNORM_SRGB: return ffx::kFormatB8G8R8A8Srgb;

        case DXGI_FORMAT_R16G16_TYPELESS: return ffx::kFormatR16G16Typeless;
        case DXGI_FORMAT_R16G16_FLOAT: return ffx::kFormatR16G16Float;
        case DXGI_FORMAT_R16G16_UINT: return ffx::kFormatR16G16Uint;

        case DXGI_FORMAT_R32_UINT: return ffx::kFormatR32Uint;
        case DXGI_FORMAT_R32_TYPELESS: return ffx::kFormatR32Typeless;
        case DXGI_FORMAT_D32_FLOAT:
        case DXGI_FORMAT_R32_FLOAT: return ffx::kFormatR32Float;

        case DXGI_FORMAT_R8G8_UINT: return ffx::kFormatR8G8Uint;
        case DXGI_FORMAT_R8G8_TYPELESS: return ffx::kFormatR8G8Typeless;
        case DXGI_FORMAT_R8G8_UNORM: return ffx::kFormatR8G8Unorm;

        case DXGI_FORMAT_R16_TYPELESS: return ffx::kFormatR16Typeless;
        case DXGI_FORMAT_R16_FLOAT: return ffx::kFormatR16Float;
        case DXGI_FORMAT_R16_UINT: return ffx::kFormatR16Uint;
        case DXGI_FORMAT_D16_UNORM:
        case DXGI_FORMAT_R16_UNORM: return ffx::kFormatR16Unorm;
        case DXGI_FORMAT_R16_SNORM: return ffx::kFormatR16Snorm;

        case DXGI_FORMAT_R8_TYPELESS: return ffx::kFormatR8Typeless;
        case DXGI_FORMAT_R8_UNORM:
        case DXGI_FORMAT_A8_UNORM: return ffx::kFormatR8Unorm;
        case DXGI_FORMAT_R8_SNORM: return ffx::kFormatR8Snorm;
        case DXGI_FORMAT_R8_UINT: return ffx::kFormatR8Uint;

        case DXGI_FORMAT_R9G9B9E5_SHAREDEXP: return ffx::kFormatR9G9B9E5SharedExp;

        default: return ffx::kFormatUnknown;
    }
}

bool IsDepthFormat(DXGI_FORMAT format) {
    switch (format) {
        case DXGI_FORMAT_D16_UNORM:
        case DXGI_FORMAT_D24_UNORM_S8_UINT:
        case DXGI_FORMAT_D32_FLOAT:
        case DXGI_FORMAT_D32_FLOAT_S8X24_UINT:
        case DXGI_FORMAT_R24G8_TYPELESS:
        case DXGI_FORMAT_R32G8X24_TYPELESS:
        case DXGI_FORMAT_R32_TYPELESS:
        case DXGI_FORMAT_R16_TYPELESS: return true;
        default: return false;
    }
}

bool IsMotionVectorCandidateFormat(DXGI_FORMAT format) {
    switch (format) {
        case DXGI_FORMAT_R16G16_FLOAT:
        case DXGI_FORMAT_R32G32_FLOAT:
        case DXGI_FORMAT_R16G16_TYPELESS:
        case DXGI_FORMAT_R32G32_TYPELESS:
        // Some engines pack velocity into the RG half of a wider target.
        case DXGI_FORMAT_R16G16B16A16_FLOAT: return true;
        default: return false;
    }
}

const char* FormatName(DXGI_FORMAT format) {
    switch (format) {
        case DXGI_FORMAT_R16G16_FLOAT: return "R16G16_FLOAT";
        case DXGI_FORMAT_R32G32_FLOAT: return "R32G32_FLOAT";
        case DXGI_FORMAT_R16G16B16A16_FLOAT: return "R16G16B16A16_FLOAT";
        case DXGI_FORMAT_R11G11B10_FLOAT: return "R11G11B10_FLOAT";
        case DXGI_FORMAT_R10G10B10A2_UNORM: return "R10G10B10A2_UNORM";
        case DXGI_FORMAT_R8G8B8A8_UNORM: return "R8G8B8A8_UNORM";
        case DXGI_FORMAT_R8G8B8A8_UNORM_SRGB: return "R8G8B8A8_UNORM_SRGB";
        case DXGI_FORMAT_B8G8R8A8_UNORM: return "B8G8R8A8_UNORM";
        case DXGI_FORMAT_B8G8R8A8_UNORM_SRGB: return "B8G8R8A8_UNORM_SRGB";
        case DXGI_FORMAT_D32_FLOAT: return "D32_FLOAT";
        case DXGI_FORMAT_D24_UNORM_S8_UINT: return "D24_UNORM_S8_UINT";
        case DXGI_FORMAT_D32_FLOAT_S8X24_UINT: return "D32_FLOAT_S8X24_UINT";
        case DXGI_FORMAT_R32_TYPELESS: return "R32_TYPELESS";
        case DXGI_FORMAT_R24G8_TYPELESS: return "R24G8_TYPELESS";
        case DXGI_FORMAT_R16_TYPELESS: return "R16_TYPELESS";
        case DXGI_FORMAT_D16_UNORM: return "D16_UNORM";
        default: return "DXGI_FORMAT(other)";
    }
}

}  // namespace bfsr::fsr

#endif  // _WIN32
