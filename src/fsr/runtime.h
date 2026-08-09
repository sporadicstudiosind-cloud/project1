// beamng-fsr — thin, checked wrapper over AMD's FidelityFX API DLLs.
//
// AMD ships the API as pre-built, signed libraries; FidelityFX SDK 2.x
// requires going through amd_fidelityfx_loader_dx12.dll, which in turn loads
// amd_fidelityfx_upscaler_dx12.dll and amd_fidelityfx_framegeneration_dx12.dll
// from the same directory. We resolve the five documented entry points with
// GetProcAddress and never touch the binaries in any other way.
#pragma once

#include <string>
#include <vector>

#include "core/result.h"
#include "fsr/ffx_api_abi.h"
#include "fsr/provider.h"

#if defined(_WIN32)
#include <windows.h>
#endif

namespace bfsr::fsr {

/// Names of the AMD binaries the mod expects to find. Kept in one place so the
/// installer docs, the missing-file diagnostics and the loader agree.
struct SdkFileNames {
    static constexpr const char* kLoader = "amd_fidelityfx_loader_dx12.dll";
    static constexpr const char* kUpscaler = "amd_fidelityfx_upscaler_dx12.dll";
    static constexpr const char* kFrameGeneration = "amd_fidelityfx_framegeneration_dx12.dll";
};

class Runtime {
public:
    Runtime() = default;
    ~Runtime();

    Runtime(const Runtime&) = delete;
    Runtime& operator=(const Runtime&) = delete;

    /// Loads the loader DLL. `search_directories` are tried in order before
    /// falling back to the OS search path. Idempotent.
    Status Load(const std::vector<std::string>& search_directories);
    bool loaded() const { return loaded_; }

    /// Absolute path of the loader DLL that was actually used, for the status
    /// report ("which copy of the SDK am I running?" is a common support
    /// question).
    const std::string& loader_path() const { return loader_path_; }

    /// Routes the runtime's own diagnostics into our log. `verbose` maps to
    /// FFX_API_CONFIGURE_GLOBALDEBUG_LEVEL_VERBOSE, otherwise errors+warnings.
    Status EnableGlobalDebugMessages(uint32_t effect_id, bool verbose);

    /// Enumerates the providers the runtime can offer for `create_desc_type` on
    /// `device`. AMD filters this list by what the device can actually run, so
    /// FSR 4 is absent on hardware that cannot execute it.
    Result<std::vector<ProviderInfo>> EnumerateProviders(uint64_t create_desc_type, void* device);

    // Direct pass-throughs. Each logs the failing call site on error.
    uint32_t CreateContext(ffx::Context* context, ffx::Header* desc);
    uint32_t DestroyContext(ffx::Context* context);
    uint32_t Configure(ffx::Context* context, const ffx::Header* desc);
    uint32_t Query(ffx::Context* context, ffx::Header* desc);
    uint32_t Dispatch(ffx::Context* context, const ffx::Header* desc);

private:
    void Unload();

    bool loaded_ = false;
    std::string loader_path_;
#if defined(_WIN32)
    HMODULE module_ = nullptr;
#endif
    ffx::PfnCreateContext create_context_ = nullptr;
    ffx::PfnDestroyContext destroy_context_ = nullptr;
    ffx::PfnConfigure configure_ = nullptr;
    ffx::PfnQuery query_ = nullptr;
    ffx::PfnDispatch dispatch_ = nullptr;
};

/// Chains `next` after `head` in the ffxApiHeader linked list. The FidelityFX
/// API uses pNext chaining for optional descriptors exactly like Vulkan.
inline void ChainAfter(ffx::Header* head, ffx::Header* next) {
    next->pNext = head->pNext;
    head->pNext = next;
}

}  // namespace bfsr::fsr
