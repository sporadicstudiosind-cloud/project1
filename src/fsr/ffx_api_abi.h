// beamng-fsr — declaration of the AMD FidelityFX API C ABI.
//
// WHY THIS FILE EXISTS
// --------------------
// The AMD FSR SDK licence permits redistribution *in binary form only*, so we
// do not vendor AMD's headers into this repository. What we do instead is what
// any program does when it talks to an external C library it cannot ship:
// declare the ABI it calls. Everything below is a plain-C structure layout and
// a set of integer constants, transcribed from the public API contract of
// AMD FSR SDK 2.3.0 ("Redstone").
//
// CORRECTNESS IS ENFORCED, NOT ASSUMED
// ------------------------------------
// tests/ffx_abi_conformance.cpp includes *both* this header and AMD's real
// headers (from a locally fetched SDK, path supplied via the CMake option
// BFSR_FIDELITYFX_SDK_DIR) and static_asserts that every struct size, member
// offset and constant matches. Configure with -DBFSR_FIDELITYFX_SDK_DIR=... to
// build it. If AMD changes the ABI, that test stops compiling — which is
// exactly what should happen.
//
// Pinned against: AMD FSR SDK 2.3.0
//   upscaler 4.1.1 | frame generation 4.0.1 | FG swapchain (DX12) 3.1.7
#pragma once

#include <cstdint>

#if defined(_WIN32)
#include <d3d12.h>
#include <dxgi1_5.h>
#endif

namespace bfsr::ffx {

// --------------------------------------------------------------------------
// Identifiers and struct-type computation
// --------------------------------------------------------------------------

inline constexpr uint32_t kEffectMask = 0x00ff0000u;
inline constexpr uint32_t kBackendMask = 0xff000000u;

inline constexpr uint32_t kEffectIdUpscale = 0x00010000u;
inline constexpr uint32_t kEffectIdFrameGeneration = 0x00020000u;
inline constexpr uint32_t kEffectIdFrameGenerationSwapChain = 0x00030000u;

inline constexpr uint32_t kBackendIdDx12 = 0x00000000u;

constexpr uint32_t MakeEffectSubId(uint32_t effect_id, uint32_t subversion) {
    return (effect_id & kEffectMask) | (subversion & ~kEffectMask);
}

constexpr uint32_t MakeBackendEffectSubId(uint32_t backend_id, uint32_t effect_id,
                                          uint32_t subversion) {
    return (subversion & ~kEffectMask) | (effect_id & kEffectMask) | (backend_id & kBackendMask) |
           (subversion & ~(kBackendMask | kEffectMask));
}

constexpr uint32_t MakeVersion(uint32_t major, uint32_t minor, uint32_t patch) {
    return (major << 22) | (minor << 12) | patch;
}

/// Versions of the API *this build was written against*. They are handed to
/// the runtime through the ...DescVersion structures so AMD's loader can keep
/// ABI compatibility when it is newer than we are.
inline constexpr uint32_t kUpscalerVersion = MakeVersion(4, 1, 1);
inline constexpr uint32_t kFrameGenerationVersion = MakeVersion(4, 0, 1);
inline constexpr uint32_t kFrameGenerationSwapChainDx12Version = MakeVersion(3, 1, 7);

// --------------------------------------------------------------------------
// Return codes
// --------------------------------------------------------------------------

enum ReturnCode : uint32_t {
    kReturnOk = 0,
    kReturnError = 1,
    kReturnErrorUnknownDescType = 2,
    kReturnErrorRuntimeError = 3,
    kReturnNoProvider = 4,
    kReturnErrorMemory = 5,
    kReturnErrorParameter = 6,
    kReturnProviderNoSupportNewDescType = 7,
};

const char* ReturnCodeToString(uint32_t code) noexcept;

// --------------------------------------------------------------------------
// Core types
// --------------------------------------------------------------------------

using Context = void*;
using StructType = uint64_t;
using MessageFn = void (*)(uint32_t type, const wchar_t* message);

struct Header {
    StructType type;
    Header* pNext;
};

struct AllocationCallbacks {
    void* pUserData;
    void* (*alloc)(void* pUserData, uint64_t size);
    void (*dealloc)(void* pUserData, void* pMem);
};

struct Dimensions2D {
    uint32_t width;
    uint32_t height;
};

struct FloatCoords2D {
    float x;
    float y;
};

struct Rect2D {
    int32_t left;
    int32_t top;
    int32_t width;
    int32_t height;
};

/// Ordinal enum — the numeric values are the ABI, so the order below must not
/// be disturbed. Mirrors FfxApiSurfaceFormat.
enum SurfaceFormat : uint32_t {
    kFormatUnknown = 0,
    kFormatR32G32B32A32Typeless,
    kFormatR32G32B32A32Uint,
    kFormatR32G32B32A32Float,
    kFormatR16G16B16A16Float,
    kFormatR32G32B32Float,
    kFormatR32G32Float,
    kFormatR8Uint,
    kFormatR32Uint,
    kFormatR8G8B8A8Typeless,
    kFormatR8G8B8A8Unorm,
    kFormatR8G8B8A8Snorm,
    kFormatR8G8B8A8Srgb,
    kFormatB8G8R8A8Typeless,
    kFormatB8G8R8A8Unorm,
    kFormatB8G8R8A8Srgb,
    kFormatR11G11B10Float,
    kFormatR10G10B10A2Unorm,
    kFormatR16G16Float,
    kFormatR16G16Uint,
    kFormatR16G16Sint,
    kFormatR16Float,
    kFormatR16Uint,
    kFormatR16Unorm,
    kFormatR16Snorm,
    kFormatR8Unorm,
    kFormatR8G8Unorm,
    kFormatR8G8Uint,
    kFormatR32Float,
    kFormatR9G9B9E5SharedExp,
    kFormatR16G16B16A16Typeless,
    kFormatR32G32Typeless,
    kFormatR10G10B10A2Typeless,
    kFormatR16G16Typeless,
    kFormatR16Typeless,
    kFormatR8Typeless,
    kFormatR8G8Typeless,
    kFormatR32Typeless,
    kFormatR32G32Uint,
    kFormatR8Snorm,
};

enum ResourceUsage : uint32_t {
    kUsageReadOnly = 0,
    kUsageRenderTarget = 1u << 0,
    kUsageUav = 1u << 1,
    kUsageDepthTarget = 1u << 2,
    kUsageIndirect = 1u << 3,
    kUsageArrayView = 1u << 4,
    kUsageStencilTarget = 1u << 5,
    kUsageDccRenderTarget = 1u << 15,
};

enum ResourceState : uint32_t {
    kStateCommon = 1u << 0,
    kStateUnorderedAccess = 1u << 1,
    kStateComputeRead = 1u << 2,
    kStatePixelRead = 1u << 3,
    kStatePixelComputeRead = kStatePixelRead | kStateComputeRead,
    kStateCopySrc = 1u << 4,
    kStateCopyDest = 1u << 5,
    kStateGenericRead = kStateCopySrc | kStateComputeRead,
    kStateIndirectArgument = 1u << 6,
    kStatePresent = 1u << 7,
    kStateRenderTarget = 1u << 8,
    kStateDepthAttachment = 1u << 9,
};

enum ResourceType : uint32_t {
    kResourceTypeBuffer = 0,
    kResourceTypeTexture1D,
    kResourceTypeTexture2D,
    kResourceTypeTextureCube,
    kResourceTypeTexture3D,
};

enum ResourceFlags : uint32_t {
    kResourceFlagsNone = 0,
    kResourceFlagsAliasable = 1u << 0,
    kResourceFlagsUndefined = 1u << 1,
};

enum BackbufferTransferFunction : uint32_t {
    kTransferFunctionSrgb = 0,
    kTransferFunctionPq = 1,
    kTransferFunctionScrgb = 2,
};

struct ResourceDescription {
    uint32_t type;
    uint32_t format;
    uint32_t width;   ///< union with `size` for buffers
    uint32_t height;  ///< union with `stride` for buffers
    uint32_t depth;   ///< union with `alignment` for buffers
    uint32_t mipCount;
    uint32_t flags;
    uint32_t usage;
};

struct Resource {
    void* resource;
    ResourceDescription description;
    uint32_t state;
};

struct EffectMemoryUsage {
    uint64_t totalUsageInBytes;
    uint64_t aliasableUsageInBytes;
};

// --------------------------------------------------------------------------
// General descriptors
// --------------------------------------------------------------------------

inline constexpr uint32_t kQueryDescTypeGetVersions = 4u;
struct QueryDescGetVersions {
    Header header;
    uint64_t createDescType;
    void* device;
    uint64_t* outputCount;
    uint64_t* versionIds;
    const char** versionNames;
};

inline constexpr uint32_t kDescTypeOverrideVersion = 5u;
struct OverrideVersion {
    Header header;
    uint64_t versionId;
};

inline constexpr uint32_t kQueryDescTypeGetProviderVersion = 6u;
struct QueryGetProviderVersion {
    Header header;
    uint64_t versionId;
    const char* versionName;
};

inline constexpr uint32_t kConfigureDescTypeGlobalDebug = 7u;
struct ConfigureDescGlobalDebug {
    Header header;
    uint64_t effectId;
    MessageFn fpMessage;
    uint32_t debugLevel;
};

inline constexpr uint32_t kGlobalDebugLevelSilence = 0x0000000u;
inline constexpr uint32_t kGlobalDebugLevelErrors = 0x0000001u;
inline constexpr uint32_t kGlobalDebugLevelWarnings = 0x0000002u;
inline constexpr uint32_t kGlobalDebugLevelVerbose = 0xfffffffu;

inline constexpr uint32_t kMessageTypeError = 0;
inline constexpr uint32_t kMessageTypeWarning = 1;

#if defined(_WIN32)
inline constexpr uint32_t kCreateContextDescTypeBackendDx12 =
    MakeBackendEffectSubId(kBackendIdDx12, 0u, 0x02u);
struct CreateBackendDX12Desc {
    Header header;
    ID3D12Device* device;
};
#endif

// --------------------------------------------------------------------------
// Upscale effect
// --------------------------------------------------------------------------

enum UpscaleQualityMode : uint32_t {
    kQualityModeNativeAa = 0,
    kQualityModeQuality = 1,
    kQualityModeBalanced = 2,
    kQualityModePerformance = 3,
    kQualityModeUltraPerformance = 4,
};

enum CreateUpscaleFlags : uint32_t {
    kUpscaleEnableHighDynamicRange = 1u << 0,
    kUpscaleEnableDisplayResolutionMotionVectors = 1u << 1,
    kUpscaleEnableMotionVectorsJitterCancellation = 1u << 2,
    kUpscaleEnableDepthInverted = 1u << 3,
    kUpscaleEnableDepthInfinite = 1u << 4,
    kUpscaleEnableAutoExposure = 1u << 5,
    kUpscaleEnableDynamicResolution = 1u << 6,
    kUpscaleEnableDebugChecking = 1u << 7,
    kUpscaleEnableNonLinearColorspace = 1u << 8,
    kUpscaleEnableDebugVisualization = 1u << 9,
};

enum DispatchUpscaleFlags : uint32_t {
    kUpscaleFlagDrawDebugView = 1u << 0,
    kUpscaleFlagNonLinearColorSrgb = 1u << 1,
    kUpscaleFlagNonLinearColorPq = 1u << 2,
};

inline constexpr uint32_t kCreateContextDescTypeUpscale = MakeEffectSubId(kEffectIdUpscale, 0x00u);
struct CreateContextDescUpscale {
    Header header;
    uint32_t flags;
    Dimensions2D maxRenderSize;
    Dimensions2D maxUpscaleSize;
    MessageFn fpMessage;
};

inline constexpr uint32_t kDispatchDescTypeUpscale = MakeEffectSubId(kEffectIdUpscale, 0x01u);
struct DispatchDescUpscale {
    Header header;
    void* commandList;
    Resource color;
    Resource depth;
    Resource motionVectors;
    Resource exposure;
    Resource reactive;
    Resource transparencyAndComposition;
    Resource output;
    FloatCoords2D jitterOffset;
    FloatCoords2D motionVectorScale;
    Dimensions2D renderSize;
    Dimensions2D upscaleSize;
    bool enableSharpening;
    float sharpness;
    float frameTimeDelta;
    float preExposure;
    bool reset;
    float cameraNear;
    float cameraFar;
    float cameraFovAngleVertical;
    float viewSpaceToMetersFactor;
    uint32_t flags;
};

inline constexpr uint32_t kQueryDescTypeUpscaleGetUpscaleRatioFromQualityMode =
    MakeEffectSubId(kEffectIdUpscale, 0x02u);
struct QueryDescUpscaleGetUpscaleRatioFromQualityMode {
    Header header;
    uint32_t qualityMode;
    float* pOutUpscaleRatio;
};

inline constexpr uint32_t kQueryDescTypeUpscaleGetRenderResolutionFromQualityMode =
    MakeEffectSubId(kEffectIdUpscale, 0x03u);
struct QueryDescUpscaleGetRenderResolutionFromQualityMode {
    Header header;
    uint32_t displayWidth;
    uint32_t displayHeight;
    uint32_t qualityMode;
    uint32_t* pOutRenderWidth;
    uint32_t* pOutRenderHeight;
};

inline constexpr uint32_t kQueryDescTypeUpscaleGetJitterPhaseCount =
    MakeEffectSubId(kEffectIdUpscale, 0x04u);
struct QueryDescUpscaleGetJitterPhaseCount {
    Header header;
    uint32_t renderWidth;
    uint32_t displayWidth;
    int32_t* pOutPhaseCount;
};

inline constexpr uint32_t kQueryDescTypeUpscaleGetJitterOffset =
    MakeEffectSubId(kEffectIdUpscale, 0x05u);
struct QueryDescUpscaleGetJitterOffset {
    Header header;
    int32_t index;
    int32_t phaseCount;
    float* pOutX;
    float* pOutY;
};

inline constexpr uint32_t kConfigureDescTypeUpscaleKeyValue =
    MakeEffectSubId(kEffectIdUpscale, 0x07u);
struct ConfigureDescUpscaleKeyValue {
    Header header;
    uint64_t key;
    uint64_t u64;
    void* ptr;
};

enum ConfigureUpscaleKey : uint64_t {
    kUpscaleKeyVelocityFactor = 0,
    kUpscaleKeyReactivenessScale = 1,
    kUpscaleKeyShadingChangeScale = 2,
    kUpscaleKeyAccumulationAddedPerFrame = 3,
    kUpscaleKeyMinDisocclusionAccumulation = 4,
};

inline constexpr uint32_t kQueryDescTypeUpscaleGpuMemoryUsage =
    MakeEffectSubId(kEffectIdUpscale, 0x08u);
struct QueryDescUpscaleGetGPUMemoryUsage {
    Header header;
    EffectMemoryUsage* gpuMemoryUsageUpscaler;
};

inline constexpr uint32_t kQueryDescTypeFrameGenerationGpuMemoryUsage =
    MakeEffectSubId(kEffectIdFrameGeneration, 0x07u);
struct QueryDescFrameGenerationGetGPUMemoryUsage {
    Header header;
    EffectMemoryUsage* gpuMemoryUsageFrameGeneration;
};

inline constexpr uint32_t kQueryDescTypeUpscaleGetResourceRequirements =
    MakeEffectSubId(kEffectIdUpscale, 0x0au);
struct QueryDescUpscaleGetResourceRequirements {
    Header header;
    uint64_t required_resources;
    uint64_t optional_resources;
};

enum QueryResourceIdentifiers : uint64_t {
    kQueryResourceInputColor = 1u << 0,
    kQueryResourceInputDepth = 1u << 1,
    kQueryResourceInputMotionVectors = 1u << 2,
    kQueryResourceInputExposure = 1u << 3,
    kQueryResourceInputReactiveMask = 1u << 4,
    kQueryResourceInputTransparencyComposition = 1u << 5,
};

inline constexpr uint32_t kCreateContextDescTypeUpscaleVersion =
    MakeEffectSubId(kEffectIdUpscale, 0x0bu);
struct CreateContextDescUpscaleVersion {
    Header header;
    uint32_t version;
};

// --------------------------------------------------------------------------
// Frame generation effect
// --------------------------------------------------------------------------

enum CreateFrameGenerationFlags : uint32_t {
    kFgEnableAsyncWorkloadSupport = 1u << 0,
    kFgEnableDisplayResolutionMotionVectors = 1u << 1,
    kFgEnableMotionVectorsJitterCancellation = 1u << 2,
    kFgEnableDepthInverted = 1u << 3,
    kFgEnableDepthInfinite = 1u << 4,
    kFgEnableHighDynamicRange = 1u << 5,
    kFgEnableDebugChecking = 1u << 6,
};

enum DispatchFrameGenerationFlags : uint32_t {
    kFgFlagDrawDebugTearLines = 1u << 0,
    kFgFlagDrawDebugResetIndicators = 1u << 1,
    kFgFlagDrawDebugView = 1u << 2,
    kFgFlagNoSwapchainContextNotify = 1u << 3,
    kFgFlagDrawDebugPacingLines = 1u << 4,
};

enum UiCompositionFlags : uint32_t {
    kUiCompositionUsePremulAlpha = 1u << 0,
    kUiCompositionEnableInternalUiDoubleBuffering = 1u << 1,
};

inline constexpr uint32_t kCreateContextDescTypeFrameGeneration =
    MakeEffectSubId(kEffectIdFrameGeneration, 0x01u);
struct CreateContextDescFrameGeneration {
    Header header;
    uint32_t flags;
    Dimensions2D displaySize;
    Dimensions2D maxRenderSize;
    uint32_t backBufferFormat;
};

inline constexpr uint32_t kCallbackDescTypeFrameGenerationPresent =
    MakeEffectSubId(kEffectIdFrameGeneration, 0x05u);
struct CallbackDescFrameGenerationPresent {
    Header header;
    void* device;
    void* commandList;
    Resource currentBackBuffer;
    Resource currentUI;
    Resource outputSwapChainBuffer;
    bool isGeneratedFrame;
    uint64_t frameID;
};

inline constexpr uint32_t kDispatchDescTypeFrameGeneration =
    MakeEffectSubId(kEffectIdFrameGeneration, 0x03u);
struct DispatchDescFrameGeneration {
    Header header;
    void* commandList;
    Resource presentColor;
    Resource outputs[4];
    uint32_t numGeneratedFrames;
    bool reset;
    uint32_t backbufferTransferFunction;
    float minMaxLuminance[2];
    Rect2D generationRect;
    uint64_t frameID;
};

using PresentCallbackFn = uint32_t (*)(CallbackDescFrameGenerationPresent* params, void* pUserCtx);
using FrameGenerationDispatchFn = uint32_t (*)(DispatchDescFrameGeneration* params, void* pUserCtx);

inline constexpr uint32_t kConfigureDescTypeFrameGeneration =
    MakeEffectSubId(kEffectIdFrameGeneration, 0x02u);
struct ConfigureDescFrameGeneration {
    Header header;
    void* swapChain;
    PresentCallbackFn presentCallback;
    void* presentCallbackUserContext;
    FrameGenerationDispatchFn frameGenerationCallback;
    void* frameGenerationCallbackUserContext;
    bool frameGenerationEnabled;
    bool allowAsyncWorkloads;
    Resource HUDLessColor;
    uint32_t flags;
    bool onlyPresentGenerated;
    Rect2D generationRect;
    uint64_t frameID;
};

inline constexpr uint32_t kDispatchDescTypeFrameGenerationPrepareV2 =
    MakeEffectSubId(kEffectIdFrameGeneration, 0x0cu);
struct DispatchDescFrameGenerationPrepareV2 {
    Header header;
    uint64_t frameID;
    uint32_t flags;
    void* commandList;
    Dimensions2D renderSize;
    FloatCoords2D jitterOffset;
    FloatCoords2D motionVectorScale;
    float frameTimeDelta;
    bool reset;
    float cameraNear;
    float cameraFar;
    float cameraFovAngleVertical;
    float viewSpaceToMetersFactor;
    Resource depth;
    Resource motionVectors;
    float cameraPosition[3];
    float cameraUp[3];
    float cameraRight[3];
    float cameraForward[3];
};

inline constexpr uint32_t kCreateContextDescTypeFrameGenerationVersion =
    MakeEffectSubId(kEffectIdFrameGeneration, 0x0eu);
struct CreateContextDescFrameGenerationVersion {
    Header header;
    uint32_t version;
};

// --------------------------------------------------------------------------
// Frame generation swapchain (DX12)
// --------------------------------------------------------------------------

#if defined(_WIN32)

inline constexpr uint32_t kCreateContextDescTypeFgSwapChainWrapDx12 =
    MakeBackendEffectSubId(kBackendIdDx12, kEffectIdFrameGenerationSwapChain, 0x01u);
struct CreateContextDescFrameGenerationSwapChainWrapDX12 {
    Header header;
    IDXGISwapChain4** swapchain;
    ID3D12CommandQueue* gameQueue;
};

inline constexpr uint32_t kConfigureDescTypeFgSwapChainRegisterUiResourceDx12 =
    MakeBackendEffectSubId(kBackendIdDx12, kEffectIdFrameGenerationSwapChain, 0x02u);
struct ConfigureDescFrameGenerationSwapChainRegisterUiResourceDX12 {
    Header header;
    Resource uiResource;
    uint32_t flags;
};

inline constexpr uint32_t kQueryDescTypeFgSwapChainInterpolationCommandListDx12 =
    MakeBackendEffectSubId(kBackendIdDx12, kEffectIdFrameGenerationSwapChain, 0x03u);
struct QueryDescFrameGenerationSwapChainInterpolationCommandListDX12 {
    Header header;
    void** pOutCommandList;
};

inline constexpr uint32_t kQueryDescTypeFgSwapChainInterpolationTextureDx12 =
    MakeBackendEffectSubId(kBackendIdDx12, kEffectIdFrameGenerationSwapChain, 0x04u);
struct QueryDescFrameGenerationSwapChainInterpolationTextureDX12 {
    Header header;
    Resource* pOutTexture;
};

inline constexpr uint32_t kDispatchDescTypeFgSwapChainWaitForPresentsDx12 =
    MakeBackendEffectSubId(kBackendIdDx12, kEffectIdFrameGenerationSwapChain, 0x07u);
struct DispatchDescFrameGenerationSwapChainWaitForPresentsDX12 {
    Header header;
};

inline constexpr uint32_t kConfigureDescTypeFgSwapChainKeyValueDx12 =
    MakeBackendEffectSubId(kBackendIdDx12, kEffectIdFrameGenerationSwapChain, 0x08u);
struct ConfigureDescFrameGenerationSwapChainKeyValueDX12 {
    Header header;
    uint64_t key;
    uint64_t u64;
    void* ptr;
};

enum ConfigureFgSwapChainKeyDx12 : uint64_t {
    kFgSwapChainKeyWaitCallback = 0,
    kFgSwapChainKeyFramePacingTuning = 2,
};

inline constexpr uint32_t kCreateContextDescTypeFgSwapChainVersionDx12 =
    MakeBackendEffectSubId(kBackendIdDx12, kEffectIdFrameGenerationSwapChain, 0x0bu);
struct CreateContextDescFrameGenerationSwapChainVersionDX12 {
    Header header;
    uint32_t version;
};

struct SwapchainFramePacingTuning {
    float safetyMarginInMs;
    float varianceFactor;
    bool allowHybridSpin;
    uint32_t hybridSpinTime;
    bool allowWaitForSingleObjectOnFence;
};

#endif  // _WIN32

// --------------------------------------------------------------------------
// Entry points exported by amd_fidelityfx_loader_dx12.dll
// --------------------------------------------------------------------------

using PfnCreateContext = uint32_t (*)(Context* context, Header* desc,
                                      const AllocationCallbacks* memCb);
using PfnDestroyContext = uint32_t (*)(Context* context, const AllocationCallbacks* memCb);
using PfnConfigure = uint32_t (*)(Context* context, const Header* desc);
using PfnQuery = uint32_t (*)(Context* context, Header* desc);
using PfnDispatch = uint32_t (*)(Context* context, const Header* desc);

}  // namespace bfsr::ffx
