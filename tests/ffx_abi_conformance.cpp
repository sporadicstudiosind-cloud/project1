// Compile-only conformance test.
//
// Includes AMD's real FidelityFX headers alongside our re-declared ABI in
// src/fsr/ffx_api_abi.h and asserts that they describe the same binary
// interface. Nothing here runs; if it compiles, the ABI matches.
//
// Built only when -DBFSR_FIDELITYFX_SDK_DIR=<path to a checkout of
// GPUOpen-LibrariesAndSDKs/FidelityFX-SDK> is passed to CMake, because AMD's
// headers are deliberately not vendored into this repository.

#include <cstddef>

// AMD headers (namespace-less C).
#include "api/include/dx12/ffx_api_dx12.h"
#include "api/include/ffx_api.h"
#include "api/include/ffx_api_types.h"
#include "framegeneration/include/dx12/ffx_api_framegeneration_dx12.h"
#include "framegeneration/include/ffx_framegeneration.h"
#include "framegeneration/include/ffx_framegeneration_api_types.h"
#include "upscalers/include/ffx_upscale.h"

#include "fsr/ffx_api_abi.h"

namespace {

namespace ours = bfsr::ffx;

#define BFSR_SAME_SIZE(theirs, ours_type) \
    static_assert(sizeof(theirs) == sizeof(ours_type), #theirs " size mismatch")

#define BFSR_SAME_OFFSET(theirs, ours_type, member)                     \
    static_assert(offsetof(theirs, member) == offsetof(ours_type, member), \
                  #theirs "::" #member " offset mismatch")

/// Compares two constants that live in differently-typed enums.
#define BFSR_SAME_CONST(theirs, ours_const)                                 \
    static_assert(static_cast<uint64_t>(theirs) == static_cast<uint64_t>(ours_const), \
                  #theirs " != " #ours_const)

// ---------------------------------------------------------------- core types
BFSR_SAME_SIZE(ffxApiHeader, ours::Header);
BFSR_SAME_OFFSET(ffxApiHeader, ours::Header, type);
BFSR_SAME_OFFSET(ffxApiHeader, ours::Header, pNext);

BFSR_SAME_SIZE(ffxAllocationCallbacks, ours::AllocationCallbacks);
BFSR_SAME_SIZE(FfxApiDimensions2D, ours::Dimensions2D);
BFSR_SAME_SIZE(FfxApiFloatCoords2D, ours::FloatCoords2D);
BFSR_SAME_SIZE(FfxApiRect2D, ours::Rect2D);
BFSR_SAME_SIZE(FfxApiEffectMemoryUsage, ours::EffectMemoryUsage);

BFSR_SAME_SIZE(FfxApiResourceDescription, ours::ResourceDescription);
BFSR_SAME_OFFSET(FfxApiResourceDescription, ours::ResourceDescription, type);
BFSR_SAME_OFFSET(FfxApiResourceDescription, ours::ResourceDescription, format);
BFSR_SAME_OFFSET(FfxApiResourceDescription, ours::ResourceDescription, width);
BFSR_SAME_OFFSET(FfxApiResourceDescription, ours::ResourceDescription, height);
BFSR_SAME_OFFSET(FfxApiResourceDescription, ours::ResourceDescription, depth);
BFSR_SAME_OFFSET(FfxApiResourceDescription, ours::ResourceDescription, mipCount);
BFSR_SAME_OFFSET(FfxApiResourceDescription, ours::ResourceDescription, flags);
BFSR_SAME_OFFSET(FfxApiResourceDescription, ours::ResourceDescription, usage);

BFSR_SAME_SIZE(FfxApiResource, ours::Resource);
BFSR_SAME_OFFSET(FfxApiResource, ours::Resource, resource);
BFSR_SAME_OFFSET(FfxApiResource, ours::Resource, description);
BFSR_SAME_OFFSET(FfxApiResource, ours::Resource, state);

// ------------------------------------------------------------- general descs
BFSR_SAME_SIZE(ffxQueryDescGetVersions, ours::QueryDescGetVersions);
BFSR_SAME_OFFSET(ffxQueryDescGetVersions, ours::QueryDescGetVersions, createDescType);
BFSR_SAME_OFFSET(ffxQueryDescGetVersions, ours::QueryDescGetVersions, device);
BFSR_SAME_OFFSET(ffxQueryDescGetVersions, ours::QueryDescGetVersions, outputCount);
BFSR_SAME_OFFSET(ffxQueryDescGetVersions, ours::QueryDescGetVersions, versionIds);
BFSR_SAME_OFFSET(ffxQueryDescGetVersions, ours::QueryDescGetVersions, versionNames);

BFSR_SAME_SIZE(ffxOverrideVersion, ours::OverrideVersion);
BFSR_SAME_OFFSET(ffxOverrideVersion, ours::OverrideVersion, versionId);

BFSR_SAME_SIZE(ffxQueryGetProviderVersion, ours::QueryGetProviderVersion);
BFSR_SAME_OFFSET(ffxQueryGetProviderVersion, ours::QueryGetProviderVersion, versionId);
BFSR_SAME_OFFSET(ffxQueryGetProviderVersion, ours::QueryGetProviderVersion, versionName);

BFSR_SAME_SIZE(ffxConfigureDescGlobalDebug, ours::ConfigureDescGlobalDebug);
BFSR_SAME_OFFSET(ffxConfigureDescGlobalDebug, ours::ConfigureDescGlobalDebug, effectId);
BFSR_SAME_OFFSET(ffxConfigureDescGlobalDebug, ours::ConfigureDescGlobalDebug, fpMessage);
BFSR_SAME_OFFSET(ffxConfigureDescGlobalDebug, ours::ConfigureDescGlobalDebug, debugLevel);

BFSR_SAME_SIZE(ffxCreateBackendDX12Desc, ours::CreateBackendDX12Desc);
BFSR_SAME_OFFSET(ffxCreateBackendDX12Desc, ours::CreateBackendDX12Desc, device);

// ------------------------------------------------------------------ upscaler
BFSR_SAME_SIZE(ffxCreateContextDescUpscale, ours::CreateContextDescUpscale);
BFSR_SAME_OFFSET(ffxCreateContextDescUpscale, ours::CreateContextDescUpscale, flags);
BFSR_SAME_OFFSET(ffxCreateContextDescUpscale, ours::CreateContextDescUpscale, maxRenderSize);
BFSR_SAME_OFFSET(ffxCreateContextDescUpscale, ours::CreateContextDescUpscale, maxUpscaleSize);
BFSR_SAME_OFFSET(ffxCreateContextDescUpscale, ours::CreateContextDescUpscale, fpMessage);

BFSR_SAME_SIZE(ffxDispatchDescUpscale, ours::DispatchDescUpscale);
BFSR_SAME_OFFSET(ffxDispatchDescUpscale, ours::DispatchDescUpscale, commandList);
BFSR_SAME_OFFSET(ffxDispatchDescUpscale, ours::DispatchDescUpscale, color);
BFSR_SAME_OFFSET(ffxDispatchDescUpscale, ours::DispatchDescUpscale, depth);
BFSR_SAME_OFFSET(ffxDispatchDescUpscale, ours::DispatchDescUpscale, motionVectors);
BFSR_SAME_OFFSET(ffxDispatchDescUpscale, ours::DispatchDescUpscale, exposure);
BFSR_SAME_OFFSET(ffxDispatchDescUpscale, ours::DispatchDescUpscale, reactive);
BFSR_SAME_OFFSET(ffxDispatchDescUpscale, ours::DispatchDescUpscale, transparencyAndComposition);
BFSR_SAME_OFFSET(ffxDispatchDescUpscale, ours::DispatchDescUpscale, output);
BFSR_SAME_OFFSET(ffxDispatchDescUpscale, ours::DispatchDescUpscale, jitterOffset);
BFSR_SAME_OFFSET(ffxDispatchDescUpscale, ours::DispatchDescUpscale, motionVectorScale);
BFSR_SAME_OFFSET(ffxDispatchDescUpscale, ours::DispatchDescUpscale, renderSize);
BFSR_SAME_OFFSET(ffxDispatchDescUpscale, ours::DispatchDescUpscale, upscaleSize);
BFSR_SAME_OFFSET(ffxDispatchDescUpscale, ours::DispatchDescUpscale, enableSharpening);
BFSR_SAME_OFFSET(ffxDispatchDescUpscale, ours::DispatchDescUpscale, sharpness);
BFSR_SAME_OFFSET(ffxDispatchDescUpscale, ours::DispatchDescUpscale, frameTimeDelta);
BFSR_SAME_OFFSET(ffxDispatchDescUpscale, ours::DispatchDescUpscale, preExposure);
BFSR_SAME_OFFSET(ffxDispatchDescUpscale, ours::DispatchDescUpscale, reset);
BFSR_SAME_OFFSET(ffxDispatchDescUpscale, ours::DispatchDescUpscale, cameraNear);
BFSR_SAME_OFFSET(ffxDispatchDescUpscale, ours::DispatchDescUpscale, cameraFar);
BFSR_SAME_OFFSET(ffxDispatchDescUpscale, ours::DispatchDescUpscale, cameraFovAngleVertical);
BFSR_SAME_OFFSET(ffxDispatchDescUpscale, ours::DispatchDescUpscale, viewSpaceToMetersFactor);
BFSR_SAME_OFFSET(ffxDispatchDescUpscale, ours::DispatchDescUpscale, flags);

BFSR_SAME_SIZE(ffxQueryDescUpscaleGetRenderResolutionFromQualityMode,
               ours::QueryDescUpscaleGetRenderResolutionFromQualityMode);
BFSR_SAME_SIZE(ffxQueryDescUpscaleGetUpscaleRatioFromQualityMode,
               ours::QueryDescUpscaleGetUpscaleRatioFromQualityMode);
BFSR_SAME_SIZE(ffxQueryDescUpscaleGetJitterPhaseCount, ours::QueryDescUpscaleGetJitterPhaseCount);
BFSR_SAME_SIZE(ffxQueryDescUpscaleGetJitterOffset, ours::QueryDescUpscaleGetJitterOffset);
BFSR_SAME_SIZE(ffxConfigureDescUpscaleKeyValue, ours::ConfigureDescUpscaleKeyValue);
BFSR_SAME_SIZE(ffxQueryDescUpscaleGetResourceRequirements,
               ours::QueryDescUpscaleGetResourceRequirements);
BFSR_SAME_SIZE(ffxCreateContextDescUpscaleVersion, ours::CreateContextDescUpscaleVersion);
BFSR_SAME_SIZE(ffxQueryDescUpscaleGetGPUMemoryUsage, ours::QueryDescUpscaleGetGPUMemoryUsage);
BFSR_SAME_SIZE(ffxQueryDescFrameGenerationGetGPUMemoryUsage,
               ours::QueryDescFrameGenerationGetGPUMemoryUsage);
BFSR_SAME_CONST(FFX_API_QUERY_DESC_TYPE_UPSCALE_GPU_MEMORY_USAGE,
                ours::kQueryDescTypeUpscaleGpuMemoryUsage);
BFSR_SAME_CONST(FFX_API_QUERY_DESC_TYPE_FRAMEGENERATION_GPU_MEMORY_USAGE,
                ours::kQueryDescTypeFrameGenerationGpuMemoryUsage);

// ---------------------------------------------------------- frame generation
BFSR_SAME_SIZE(ffxCreateContextDescFrameGeneration, ours::CreateContextDescFrameGeneration);
BFSR_SAME_OFFSET(ffxCreateContextDescFrameGeneration, ours::CreateContextDescFrameGeneration, flags);
BFSR_SAME_OFFSET(ffxCreateContextDescFrameGeneration, ours::CreateContextDescFrameGeneration,
                 displaySize);
BFSR_SAME_OFFSET(ffxCreateContextDescFrameGeneration, ours::CreateContextDescFrameGeneration,
                 maxRenderSize);
BFSR_SAME_OFFSET(ffxCreateContextDescFrameGeneration, ours::CreateContextDescFrameGeneration,
                 backBufferFormat);

BFSR_SAME_SIZE(ffxCallbackDescFrameGenerationPresent, ours::CallbackDescFrameGenerationPresent);
BFSR_SAME_OFFSET(ffxCallbackDescFrameGenerationPresent, ours::CallbackDescFrameGenerationPresent,
                 device);
BFSR_SAME_OFFSET(ffxCallbackDescFrameGenerationPresent, ours::CallbackDescFrameGenerationPresent,
                 commandList);
BFSR_SAME_OFFSET(ffxCallbackDescFrameGenerationPresent, ours::CallbackDescFrameGenerationPresent,
                 currentBackBuffer);
BFSR_SAME_OFFSET(ffxCallbackDescFrameGenerationPresent, ours::CallbackDescFrameGenerationPresent,
                 currentUI);
BFSR_SAME_OFFSET(ffxCallbackDescFrameGenerationPresent, ours::CallbackDescFrameGenerationPresent,
                 outputSwapChainBuffer);
BFSR_SAME_OFFSET(ffxCallbackDescFrameGenerationPresent, ours::CallbackDescFrameGenerationPresent,
                 isGeneratedFrame);
BFSR_SAME_OFFSET(ffxCallbackDescFrameGenerationPresent, ours::CallbackDescFrameGenerationPresent,
                 frameID);

BFSR_SAME_SIZE(ffxDispatchDescFrameGeneration, ours::DispatchDescFrameGeneration);
BFSR_SAME_OFFSET(ffxDispatchDescFrameGeneration, ours::DispatchDescFrameGeneration, presentColor);
BFSR_SAME_OFFSET(ffxDispatchDescFrameGeneration, ours::DispatchDescFrameGeneration, outputs);
BFSR_SAME_OFFSET(ffxDispatchDescFrameGeneration, ours::DispatchDescFrameGeneration,
                 numGeneratedFrames);
BFSR_SAME_OFFSET(ffxDispatchDescFrameGeneration, ours::DispatchDescFrameGeneration,
                 backbufferTransferFunction);
BFSR_SAME_OFFSET(ffxDispatchDescFrameGeneration, ours::DispatchDescFrameGeneration,
                 minMaxLuminance);
BFSR_SAME_OFFSET(ffxDispatchDescFrameGeneration, ours::DispatchDescFrameGeneration, generationRect);
BFSR_SAME_OFFSET(ffxDispatchDescFrameGeneration, ours::DispatchDescFrameGeneration, frameID);

BFSR_SAME_SIZE(ffxConfigureDescFrameGeneration, ours::ConfigureDescFrameGeneration);
BFSR_SAME_OFFSET(ffxConfigureDescFrameGeneration, ours::ConfigureDescFrameGeneration, swapChain);
BFSR_SAME_OFFSET(ffxConfigureDescFrameGeneration, ours::ConfigureDescFrameGeneration,
                 presentCallback);
BFSR_SAME_OFFSET(ffxConfigureDescFrameGeneration, ours::ConfigureDescFrameGeneration,
                 frameGenerationCallback);
BFSR_SAME_OFFSET(ffxConfigureDescFrameGeneration, ours::ConfigureDescFrameGeneration,
                 frameGenerationEnabled);
BFSR_SAME_OFFSET(ffxConfigureDescFrameGeneration, ours::ConfigureDescFrameGeneration,
                 allowAsyncWorkloads);
BFSR_SAME_OFFSET(ffxConfigureDescFrameGeneration, ours::ConfigureDescFrameGeneration, HUDLessColor);
BFSR_SAME_OFFSET(ffxConfigureDescFrameGeneration, ours::ConfigureDescFrameGeneration, flags);
BFSR_SAME_OFFSET(ffxConfigureDescFrameGeneration, ours::ConfigureDescFrameGeneration,
                 onlyPresentGenerated);
BFSR_SAME_OFFSET(ffxConfigureDescFrameGeneration, ours::ConfigureDescFrameGeneration,
                 generationRect);
BFSR_SAME_OFFSET(ffxConfigureDescFrameGeneration, ours::ConfigureDescFrameGeneration, frameID);

BFSR_SAME_SIZE(ffxDispatchDescFrameGenerationPrepareV2, ours::DispatchDescFrameGenerationPrepareV2);
BFSR_SAME_OFFSET(ffxDispatchDescFrameGenerationPrepareV2,
                 ours::DispatchDescFrameGenerationPrepareV2, frameID);
BFSR_SAME_OFFSET(ffxDispatchDescFrameGenerationPrepareV2,
                 ours::DispatchDescFrameGenerationPrepareV2, commandList);
BFSR_SAME_OFFSET(ffxDispatchDescFrameGenerationPrepareV2,
                 ours::DispatchDescFrameGenerationPrepareV2, renderSize);
BFSR_SAME_OFFSET(ffxDispatchDescFrameGenerationPrepareV2,
                 ours::DispatchDescFrameGenerationPrepareV2, jitterOffset);
BFSR_SAME_OFFSET(ffxDispatchDescFrameGenerationPrepareV2,
                 ours::DispatchDescFrameGenerationPrepareV2, motionVectorScale);
BFSR_SAME_OFFSET(ffxDispatchDescFrameGenerationPrepareV2,
                 ours::DispatchDescFrameGenerationPrepareV2, frameTimeDelta);
BFSR_SAME_OFFSET(ffxDispatchDescFrameGenerationPrepareV2,
                 ours::DispatchDescFrameGenerationPrepareV2, reset);
BFSR_SAME_OFFSET(ffxDispatchDescFrameGenerationPrepareV2,
                 ours::DispatchDescFrameGenerationPrepareV2, depth);
BFSR_SAME_OFFSET(ffxDispatchDescFrameGenerationPrepareV2,
                 ours::DispatchDescFrameGenerationPrepareV2, motionVectors);
BFSR_SAME_OFFSET(ffxDispatchDescFrameGenerationPrepareV2,
                 ours::DispatchDescFrameGenerationPrepareV2, cameraPosition);
BFSR_SAME_OFFSET(ffxDispatchDescFrameGenerationPrepareV2,
                 ours::DispatchDescFrameGenerationPrepareV2, cameraForward);

BFSR_SAME_SIZE(ffxCreateContextDescFrameGenerationVersion,
               ours::CreateContextDescFrameGenerationVersion);

// ------------------------------------------------------- FG swapchain (DX12)
BFSR_SAME_SIZE(ffxCreateContextDescFrameGenerationSwapChainWrapDX12,
               ours::CreateContextDescFrameGenerationSwapChainWrapDX12);
BFSR_SAME_OFFSET(ffxCreateContextDescFrameGenerationSwapChainWrapDX12,
                 ours::CreateContextDescFrameGenerationSwapChainWrapDX12, swapchain);
BFSR_SAME_OFFSET(ffxCreateContextDescFrameGenerationSwapChainWrapDX12,
                 ours::CreateContextDescFrameGenerationSwapChainWrapDX12, gameQueue);
BFSR_SAME_SIZE(ffxConfigureDescFrameGenerationSwapChainRegisterUiResourceDX12,
               ours::ConfigureDescFrameGenerationSwapChainRegisterUiResourceDX12);
BFSR_SAME_SIZE(ffxQueryDescFrameGenerationSwapChainInterpolationCommandListDX12,
               ours::QueryDescFrameGenerationSwapChainInterpolationCommandListDX12);
BFSR_SAME_SIZE(ffxQueryDescFrameGenerationSwapChainInterpolationTextureDX12,
               ours::QueryDescFrameGenerationSwapChainInterpolationTextureDX12);
BFSR_SAME_SIZE(ffxDispatchDescFrameGenerationSwapChainWaitForPresentsDX12,
               ours::DispatchDescFrameGenerationSwapChainWaitForPresentsDX12);
BFSR_SAME_SIZE(ffxConfigureDescFrameGenerationSwapChainKeyValueDX12,
               ours::ConfigureDescFrameGenerationSwapChainKeyValueDX12);
BFSR_SAME_SIZE(ffxCreateContextDescFrameGenerationSwapChainVersionDX12,
               ours::CreateContextDescFrameGenerationSwapChainVersionDX12);
BFSR_SAME_SIZE(FfxApiSwapchainFramePacingTuning, ours::SwapchainFramePacingTuning);
BFSR_SAME_OFFSET(FfxApiSwapchainFramePacingTuning, ours::SwapchainFramePacingTuning,
                 safetyMarginInMs);
BFSR_SAME_OFFSET(FfxApiSwapchainFramePacingTuning, ours::SwapchainFramePacingTuning, varianceFactor);
BFSR_SAME_OFFSET(FfxApiSwapchainFramePacingTuning, ours::SwapchainFramePacingTuning,
                 allowHybridSpin);
BFSR_SAME_OFFSET(FfxApiSwapchainFramePacingTuning, ours::SwapchainFramePacingTuning, hybridSpinTime);
BFSR_SAME_OFFSET(FfxApiSwapchainFramePacingTuning, ours::SwapchainFramePacingTuning,
                 allowWaitForSingleObjectOnFence);

// -------------------------------------------------------- constants & enums
BFSR_SAME_CONST(ours::kCreateContextDescTypeUpscale, FFX_API_CREATE_CONTEXT_DESC_TYPE_UPSCALE);
BFSR_SAME_CONST(ours::kDispatchDescTypeUpscale, FFX_API_DISPATCH_DESC_TYPE_UPSCALE);
BFSR_SAME_CONST(ours::kQueryDescTypeUpscaleGetRenderResolutionFromQualityMode,
              FFX_API_QUERY_DESC_TYPE_UPSCALE_GETRENDERRESOLUTIONFROMQUALITYMODE);
BFSR_SAME_CONST(ours::kQueryDescTypeUpscaleGetUpscaleRatioFromQualityMode,
              FFX_API_QUERY_DESC_TYPE_UPSCALE_GETUPSCALERATIOFROMQUALITYMODE);
BFSR_SAME_CONST(ours::kQueryDescTypeUpscaleGetJitterPhaseCount,
              FFX_API_QUERY_DESC_TYPE_UPSCALE_GETJITTERPHASECOUNT);
BFSR_SAME_CONST(ours::kQueryDescTypeUpscaleGetJitterOffset,
              FFX_API_QUERY_DESC_TYPE_UPSCALE_GETJITTEROFFSET);
BFSR_SAME_CONST(ours::kConfigureDescTypeUpscaleKeyValue,
              FFX_API_CONFIGURE_DESC_TYPE_UPSCALE_KEYVALUE);
BFSR_SAME_CONST(ours::kQueryDescTypeUpscaleGetResourceRequirements,
              FFX_API_QUERY_DESC_TYPE_UPSCALE_GET_RESOURCE_REQUIREMENTS);
BFSR_SAME_CONST(ours::kCreateContextDescTypeUpscaleVersion,
              FFX_API_CREATE_CONTEXT_DESC_TYPE_UPSCALE_VERSION);
BFSR_SAME_CONST(ours::kCreateContextDescTypeBackendDx12,
              FFX_API_CREATE_CONTEXT_DESC_TYPE_BACKEND_DX12);
BFSR_SAME_CONST(ours::kQueryDescTypeGetVersions, FFX_API_QUERY_DESC_TYPE_GET_VERSIONS);
BFSR_SAME_CONST(ours::kDescTypeOverrideVersion, FFX_API_DESC_TYPE_OVERRIDE_VERSION);
BFSR_SAME_CONST(ours::kQueryDescTypeGetProviderVersion,
              FFX_API_QUERY_DESC_TYPE_GET_PROVIDER_VERSION);
BFSR_SAME_CONST(ours::kConfigureDescTypeGlobalDebug, FFX_API_CONFIGURE_DESC_TYPE_GLOBALDEBUG);

BFSR_SAME_CONST(ours::kCreateContextDescTypeFrameGeneration,
              FFX_API_CREATE_CONTEXT_DESC_TYPE_FRAMEGENERATION);
BFSR_SAME_CONST(ours::kConfigureDescTypeFrameGeneration,
              FFX_API_CONFIGURE_DESC_TYPE_FRAMEGENERATION);
BFSR_SAME_CONST(ours::kDispatchDescTypeFrameGeneration, FFX_API_DISPATCH_DESC_TYPE_FRAMEGENERATION);
BFSR_SAME_CONST(ours::kDispatchDescTypeFrameGenerationPrepareV2,
              FFX_API_DISPATCH_DESC_TYPE_FRAMEGENERATION_PREPARE_V2);
BFSR_SAME_CONST(ours::kCallbackDescTypeFrameGenerationPresent,
              FFX_API_CALLBACK_DESC_TYPE_FRAMEGENERATION_PRESENT);
BFSR_SAME_CONST(ours::kCreateContextDescTypeFrameGenerationVersion,
              FFX_API_CREATE_CONTEXT_DESC_TYPE_FRAMEGENERATION_VERSION);

BFSR_SAME_CONST(ours::kCreateContextDescTypeFgSwapChainWrapDx12,
              FFX_API_CREATE_CONTEXT_DESC_TYPE_FRAMEGENERATIONSWAPCHAIN_WRAP_DX12);
BFSR_SAME_CONST(ours::kConfigureDescTypeFgSwapChainRegisterUiResourceDx12,
              FFX_API_CONFIGURE_DESC_TYPE_FRAMEGENERATIONSWAPCHAIN_REGISTERUIRESOURCE_DX12);
BFSR_SAME_CONST(ours::kQueryDescTypeFgSwapChainInterpolationCommandListDx12,
              FFX_API_QUERY_DESC_TYPE_FRAMEGENERATIONSWAPCHAIN_INTERPOLATIONCOMMANDLIST_DX12);
BFSR_SAME_CONST(ours::kQueryDescTypeFgSwapChainInterpolationTextureDx12,
              FFX_API_QUERY_DESC_TYPE_FRAMEGENERATIONSWAPCHAIN_INTERPOLATIONTEXTURE_DX12);
BFSR_SAME_CONST(ours::kDispatchDescTypeFgSwapChainWaitForPresentsDx12,
              FFX_API_DISPATCH_DESC_TYPE_FRAMEGENERATIONSWAPCHAIN_WAIT_FOR_PRESENTS_DX12);
BFSR_SAME_CONST(ours::kConfigureDescTypeFgSwapChainKeyValueDx12,
              FFX_API_CONFIGURE_DESC_TYPE_FRAMEGENERATIONSWAPCHAIN_KEYVALUE_DX12);
BFSR_SAME_CONST(ours::kCreateContextDescTypeFgSwapChainVersionDx12,
              FFX_API_CREATE_CONTEXT_DESC_TYPE_FRAMEGENERATIONSWAPCHAIN_VERSION_DX12);

BFSR_SAME_CONST(ours::kUpscalerVersion, FFX_UPSCALER_VERSION);
BFSR_SAME_CONST(ours::kFrameGenerationVersion, FFX_FRAMEGENERATION_VERSION);
BFSR_SAME_CONST(ours::kFrameGenerationSwapChainDx12Version,
              FFX_FRAMEGENERATION_SWAPCHAIN_DX12_VERSION);

BFSR_SAME_CONST(ours::kQualityModeNativeAa, FFX_UPSCALE_QUALITY_MODE_NATIVEAA);
BFSR_SAME_CONST(ours::kQualityModeUltraPerformance, FFX_UPSCALE_QUALITY_MODE_ULTRA_PERFORMANCE);
BFSR_SAME_CONST(ours::kUpscaleEnableHighDynamicRange, FFX_UPSCALE_ENABLE_HIGH_DYNAMIC_RANGE);
BFSR_SAME_CONST(ours::kUpscaleEnableDebugVisualization, FFX_UPSCALE_ENABLE_DEBUG_VISUALIZATION);
BFSR_SAME_CONST(ours::kFgEnableAsyncWorkloadSupport,
              FFX_FRAMEGENERATION_ENABLE_ASYNC_WORKLOAD_SUPPORT);
BFSR_SAME_CONST(ours::kFgFlagDrawDebugPacingLines, FFX_FRAMEGENERATION_FLAG_DRAW_DEBUG_PACING_LINES);
BFSR_SAME_CONST(ours::kFormatR8Snorm, FFX_API_SURFACE_FORMAT_R8_SNORM);
BFSR_SAME_CONST(ours::kFormatR16G16Float, FFX_API_SURFACE_FORMAT_R16G16_FLOAT);
BFSR_SAME_CONST(ours::kFormatR32Float, FFX_API_SURFACE_FORMAT_R32_FLOAT);
BFSR_SAME_CONST(ours::kStatePixelComputeRead, FFX_API_RESOURCE_STATE_PIXEL_COMPUTE_READ);
BFSR_SAME_CONST(ours::kUsageDccRenderTarget, FFX_API_RESOURCE_USAGE_DCC_RENDERTARGET);
BFSR_SAME_CONST(ours::kTransferFunctionScrgb, FFX_API_BACKBUFFER_TRANSFER_FUNCTION_SCRGB);
BFSR_SAME_CONST(ours::kReturnProviderNoSupportNewDescType,
              FFX_API_RETURN_PROVIDER_NO_SUPPORT_NEW_DESCTYPE);
BFSR_SAME_CONST(ours::kFgSwapChainKeyFramePacingTuning,
              FFX_API_CONFIGURE_FG_SWAPCHAIN_KEY_FRAMEPACINGTUNING);
BFSR_SAME_CONST(ours::kUpscaleKeyMinDisocclusionAccumulation,
              FFX_API_CONFIGURE_UPSCALE_KEY_FMINDISOCCLUSIONACCUMULATION);

}  // namespace
