#include "fsr/ffx_api_abi.h"

namespace bfsr::ffx {

const char* ReturnCodeToString(uint32_t code) noexcept {
    switch (code) {
        case kReturnOk: return "FFX_API_RETURN_OK";
        case kReturnError: return "FFX_API_RETURN_ERROR";
        case kReturnErrorUnknownDescType: return "FFX_API_RETURN_ERROR_UNKNOWN_DESCTYPE";
        case kReturnErrorRuntimeError: return "FFX_API_RETURN_ERROR_RUNTIME_ERROR";
        case kReturnNoProvider: return "FFX_API_RETURN_NO_PROVIDER";
        case kReturnErrorMemory: return "FFX_API_RETURN_ERROR_MEMORY";
        case kReturnErrorParameter: return "FFX_API_RETURN_ERROR_PARAMETER";
        case kReturnProviderNoSupportNewDescType:
            return "FFX_API_RETURN_PROVIDER_NO_SUPPORT_NEW_DESCTYPE";
        default: return "FFX_API_RETURN_<unknown>";
    }
}

}  // namespace bfsr::ffx
