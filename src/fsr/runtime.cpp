#include "fsr/runtime.h"

#include "core/log.h"

namespace bfsr::fsr {
namespace {

#if defined(_WIN32)
std::string ModulePath(HMODULE module) {
    char buffer[MAX_PATH * 2] = {};
    const DWORD length = ::GetModuleFileNameA(module, buffer, sizeof(buffer));
    return length > 0 ? std::string(buffer, length) : std::string();
}
#endif

#if defined(_WIN32)
std::string JoinPath(const std::string& directory, const char* file) {
    if (directory.empty()) return file;
    const char last = directory.back();
    if (last == '/' || last == '\\') return directory + file;
    return directory + "\\" + file;
}
#endif

}  // namespace

Runtime::~Runtime() { Unload(); }

void Runtime::Unload() {
#if defined(_WIN32)
    if (module_ != nullptr) {
        ::FreeLibrary(module_);
        module_ = nullptr;
    }
#endif
    create_context_ = nullptr;
    destroy_context_ = nullptr;
    configure_ = nullptr;
    query_ = nullptr;
    dispatch_ = nullptr;
    loaded_ = false;
}

Status Runtime::Load(const std::vector<std::string>& search_directories) {
    if (loaded_) return Status::Ok();

#if !defined(_WIN32)
    (void)search_directories;
    return Status::Fail(ErrorCode::kSdkMissing,
                        "the FidelityFX DX12 runtime is a Windows-only component");
#else
    std::string attempted;
    for (const std::string& directory : search_directories) {
        const std::string candidate = JoinPath(directory, SdkFileNames::kLoader);
        // LOAD_WITH_ALTERED_SEARCH_PATH makes the loader resolve its sibling
        // upscaler/frame-generation DLLs from its own directory rather than
        // from BeamNG's, which is what lets the SDK live in its own folder.
        module_ = ::LoadLibraryExA(candidate.c_str(), nullptr, LOAD_WITH_ALTERED_SEARCH_PATH);
        if (module_ != nullptr) break;
        if (!attempted.empty()) attempted += "; ";
        attempted += candidate;
    }
    if (module_ == nullptr) {
        module_ = ::LoadLibraryA(SdkFileNames::kLoader);
    }
    if (module_ == nullptr) {
        return Status::Fail(ErrorCode::kSdkMissing,
                            std::string("could not load ") + SdkFileNames::kLoader +
                                ". Tried: " + attempted +
                                ". See docs/installation in README.md for how to obtain the "
                                "AMD FidelityFX binaries.");
    }

    loader_path_ = ModulePath(module_);

    create_context_ =
        reinterpret_cast<ffx::PfnCreateContext>(::GetProcAddress(module_, "ffxCreateContext"));
    destroy_context_ =
        reinterpret_cast<ffx::PfnDestroyContext>(::GetProcAddress(module_, "ffxDestroyContext"));
    configure_ = reinterpret_cast<ffx::PfnConfigure>(::GetProcAddress(module_, "ffxConfigure"));
    query_ = reinterpret_cast<ffx::PfnQuery>(::GetProcAddress(module_, "ffxQuery"));
    dispatch_ = reinterpret_cast<ffx::PfnDispatch>(::GetProcAddress(module_, "ffxDispatch"));

    if (create_context_ == nullptr || destroy_context_ == nullptr || configure_ == nullptr ||
        query_ == nullptr || dispatch_ == nullptr) {
        Unload();
        return Status::Fail(ErrorCode::kSdkRejected,
                            std::string(SdkFileNames::kLoader) +
                                " loaded but does not export the FidelityFX API entry points; the "
                                "file is probably not the AMD loader or is a mismatched version");
    }

    loaded_ = true;
    BFSR_INFO("FidelityFX runtime loaded from '%s'", loader_path_.c_str());
    return Status::Ok();
#endif
}

Status Runtime::EnableGlobalDebugMessages(uint32_t effect_id, bool verbose) {
    if (!loaded_) return Status::Fail(ErrorCode::kNotInitialised, "runtime not loaded");

    ffx::ConfigureDescGlobalDebug desc{};
    desc.header.type = ffx::kConfigureDescTypeGlobalDebug;
    desc.effectId = effect_id;
    desc.debugLevel = verbose ? ffx::kGlobalDebugLevelVerbose
                              : (ffx::kGlobalDebugLevelErrors | ffx::kGlobalDebugLevelWarnings);
    desc.fpMessage = [](uint32_t type, const wchar_t* message) {
        // The runtime hands us wide strings; narrow them for the log with a
        // plain byte-wise copy, which is lossless for the ASCII the SDK emits.
        std::string narrow;
        for (const wchar_t* c = message; c != nullptr && *c != L'\0'; ++c) {
            narrow += (*c < 128) ? static_cast<char>(*c) : '?';
        }
        if (type == ffx::kMessageTypeError) {
            BFSR_ERROR("[ffx] %s", narrow.c_str());
        } else {
            BFSR_WARN("[ffx] %s", narrow.c_str());
        }
    };

    const uint32_t code = configure_(nullptr, &desc.header);
    if (code != ffx::kReturnOk) {
        return Status::Fail(ErrorCode::kSdkRejected,
                            std::string("ffxConfigure(GLOBALDEBUG) failed: ") +
                                ffx::ReturnCodeToString(code));
    }
    return Status::Ok();
}

Result<std::vector<ProviderInfo>> Runtime::EnumerateProviders(uint64_t create_desc_type,
                                                              void* device) {
    if (!loaded_) {
        return Error(ErrorCode::kNotInitialised, "runtime not loaded");
    }

    uint64_t count = 0;
    ffx::QueryDescGetVersions query{};
    query.header.type = ffx::kQueryDescTypeGetVersions;
    query.createDescType = create_desc_type;
    query.device = device;
    query.outputCount = &count;

    uint32_t code = query_(nullptr, &query.header);
    if (code != ffx::kReturnOk) {
        return Error(ErrorCode::kSdkRejected,
                     std::string("ffxQuery(GET_VERSIONS, count) failed: ") +
                         ffx::ReturnCodeToString(code));
    }
    if (count == 0) {
        return std::vector<ProviderInfo>{};
    }

    std::vector<uint64_t> ids(static_cast<size_t>(count), 0);
    std::vector<const char*> names(static_cast<size_t>(count), nullptr);
    query.versionIds = ids.data();
    query.versionNames = names.data();

    code = query_(nullptr, &query.header);
    if (code != ffx::kReturnOk) {
        return Error(ErrorCode::kSdkRejected,
                     std::string("ffxQuery(GET_VERSIONS, list) failed: ") +
                         ffx::ReturnCodeToString(code));
    }

    std::vector<ProviderInfo> providers;
    providers.reserve(static_cast<size_t>(count));
    for (size_t i = 0; i < static_cast<size_t>(count); ++i) {
        providers.push_back(
            MakeProviderInfo(ids[i], names[i] != nullptr ? std::string(names[i]) : std::string()));
    }
    SortProvidersNewestFirst(providers);
    return providers;
}

uint32_t Runtime::CreateContext(ffx::Context* context, ffx::Header* desc) {
    if (!loaded_) return ffx::kReturnErrorRuntimeError;
    const uint32_t code = create_context_(context, desc, nullptr);
    if (code != ffx::kReturnOk) {
        BFSR_ERROR("ffxCreateContext(type=0x%llx) failed: %s",
                   static_cast<unsigned long long>(desc->type), ffx::ReturnCodeToString(code));
    }
    return code;
}

uint32_t Runtime::DestroyContext(ffx::Context* context) {
    if (!loaded_ || context == nullptr || *context == nullptr) return ffx::kReturnOk;
    const uint32_t code = destroy_context_(context, nullptr);
    if (code != ffx::kReturnOk) {
        BFSR_WARN("ffxDestroyContext failed: %s", ffx::ReturnCodeToString(code));
    }
    *context = nullptr;
    return code;
}

uint32_t Runtime::Configure(ffx::Context* context, const ffx::Header* desc) {
    if (!loaded_) return ffx::kReturnErrorRuntimeError;
    const uint32_t code = configure_(context, desc);
    if (code != ffx::kReturnOk) {
        BFSR_ERROR("ffxConfigure(type=0x%llx) failed: %s",
                   static_cast<unsigned long long>(desc->type), ffx::ReturnCodeToString(code));
    }
    return code;
}

uint32_t Runtime::Query(ffx::Context* context, ffx::Header* desc) {
    if (!loaded_) return ffx::kReturnErrorRuntimeError;
    return query_(context, desc);
}

uint32_t Runtime::Dispatch(ffx::Context* context, const ffx::Header* desc) {
    if (!loaded_) return ffx::kReturnErrorRuntimeError;
    const uint32_t code = dispatch_(context, desc);
    if (code != ffx::kReturnOk) {
        BFSR_ERROR("ffxDispatch(type=0x%llx) failed: %s",
                   static_cast<unsigned long long>(desc->type), ffx::ReturnCodeToString(code));
    }
    return code;
}

}  // namespace bfsr::fsr
