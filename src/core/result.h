// beamng-fsr — result / error type shared by every subsystem.
#pragma once

#include <string>
#include <utility>

namespace bfsr {

/// Coarse failure classification. The UI turns these into user-facing text and
/// the fallback logic uses them to decide *what* to disable: a
/// `kUnsupportedHardware` upscaler failure disables upscaling only, whereas
/// `kHostRendererUnsupported` disables the whole mod and returns BeamNG to its
/// untouched rendering path.
enum class ErrorCode {
    kOk = 0,
    kInvalidArgument,
    kNotInitialised,
    kAlreadyInitialised,
    kSdkMissing,           ///< AMD FidelityFX DLLs not found / not loadable.
    kSdkRejected,          ///< SDK present but ffx* call returned an error.
    kUnsupportedHardware,  ///< GPU/driver cannot run the requested provider.
    kHostRendererUnsupported,  ///< Not D3D12, or device feature level too low.
    kResourceCreation,
    kSceneInputsUnavailable,  ///< No depth / motion vectors -> refuse to fake it.
    kIoError,
    kParseError,
    kInternal,
};

const char* ToString(ErrorCode code) noexcept;

/// Lightweight error carrying a machine-readable code plus a human-readable
/// reason. Every failure path in this project produces one; nothing fails
/// silently and nothing throws across a subsystem boundary.
class Error {
public:
    Error() = default;
    Error(ErrorCode code, std::string message)
        : code_(code), message_(std::move(message)) {}

    ErrorCode code() const noexcept { return code_; }
    const std::string& message() const noexcept { return message_; }

    std::string Describe() const {
        return std::string(ToString(code_)) + ": " + message_;
    }

private:
    ErrorCode code_ = ErrorCode::kInternal;
    std::string message_;
};

/// Minimal `expected`-alike. C++23's std::expected is not available on every
/// toolchain we support (mingw-w64 GCC 13 / MSVC 19.3x), so we keep our own.
template <typename T>
class Result {
public:
    Result(T value) : has_value_(true), value_(std::move(value)) {}
    Result(Error error) : has_value_(false), error_(std::move(error)) {}

    bool ok() const noexcept { return has_value_; }
    explicit operator bool() const noexcept { return has_value_; }

    T& value() noexcept { return value_; }
    const T& value() const noexcept { return value_; }
    const Error& error() const noexcept { return error_; }

    T value_or(T fallback) const { return has_value_ ? value_ : std::move(fallback); }

private:
    bool has_value_;
    T value_{};
    Error error_;
};

/// Void-returning operations use this instead of Result<void>.
class Status {
public:
    Status() = default;
    Status(Error error) : error_(std::move(error)), ok_(false) {}

    static Status Ok() { return Status(); }
    static Status Fail(ErrorCode code, std::string message) {
        return Status(Error(code, std::move(message)));
    }

    bool ok() const noexcept { return ok_; }
    explicit operator bool() const noexcept { return ok_; }
    const Error& error() const noexcept { return error_; }

private:
    Error error_;
    bool ok_ = true;
};

}  // namespace bfsr
