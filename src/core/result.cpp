#include "core/result.h"

namespace bfsr {

const char* ToString(ErrorCode code) noexcept {
    switch (code) {
        case ErrorCode::kOk: return "ok";
        case ErrorCode::kInvalidArgument: return "invalid-argument";
        case ErrorCode::kNotInitialised: return "not-initialised";
        case ErrorCode::kAlreadyInitialised: return "already-initialised";
        case ErrorCode::kSdkMissing: return "sdk-missing";
        case ErrorCode::kSdkRejected: return "sdk-rejected";
        case ErrorCode::kUnsupportedHardware: return "unsupported-hardware";
        case ErrorCode::kHostRendererUnsupported: return "host-renderer-unsupported";
        case ErrorCode::kResourceCreation: return "resource-creation-failed";
        case ErrorCode::kSceneInputsUnavailable: return "scene-inputs-unavailable";
        case ErrorCode::kIoError: return "io-error";
        case ErrorCode::kParseError: return "parse-error";
        case ErrorCode::kInternal: return "internal-error";
    }
    return "unknown";
}

}  // namespace bfsr
