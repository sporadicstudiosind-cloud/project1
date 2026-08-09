// beamng-fsr — logging.
//
// The log level is read from the configuration file at startup and re-read
// whenever the file changes, so a user can raise verbosity without a rebuild
// and without restarting BeamNG.
#pragma once

#include <cstdarg>
#include <fstream>
#include <mutex>
#include <string>

namespace bfsr {

enum class LogLevel { kOff = 0, kError = 1, kWarn = 2, kInfo = 3, kDebug = 4, kTrace = 5 };

LogLevel ParseLogLevel(const std::string& text, LogLevel fallback);
const char* ToString(LogLevel level) noexcept;

/// Process-wide logger. Writing is serialised by a mutex: D3D12 command
/// recording and the swapchain present path run on different threads and both
/// log.
class Logger {
public:
    static Logger& Instance();

    /// Opens (truncating) the log file. Safe to call more than once; a second
    /// call with a different path re-opens.
    void Open(const std::string& path, LogLevel level);
    void SetLevel(LogLevel level);
    LogLevel level() const;

    /// Mirrors output to the platform debugger (OutputDebugStringA on Windows).
    void SetDebuggerMirror(bool enabled);

    void Write(LogLevel level, const char* file, int line, const char* fmt, ...);

    /// Last N lines, newest last — surfaced in the status file so the in-game
    /// UI can show recent errors without the user opening a text editor.
    std::string TailForStatus() const;

private:
    Logger() = default;
    void Emit(LogLevel level, const std::string& line);

    mutable std::mutex mutex_;
    std::ofstream stream_;
    LogLevel level_ = LogLevel::kInfo;
    bool mirror_to_debugger_ = false;
    static constexpr int kRingCapacity = 32;
    std::string ring_[kRingCapacity];
    int ring_count_ = 0;
    int ring_head_ = 0;
};

// The parameter is spelled `bfsr_log_level` rather than `level` so it cannot
// capture the `level()` accessor call in the expansion.
#define BFSR_LOG(bfsr_log_level, ...)                                            \
    do {                                                                         \
        ::bfsr::Logger& bfsr_logger = ::bfsr::Logger::Instance();                \
        if (static_cast<int>(bfsr_logger.level()) >=                             \
            static_cast<int>(bfsr_log_level)) {                                  \
            bfsr_logger.Write((bfsr_log_level), __FILE__, __LINE__, __VA_ARGS__); \
        }                                                                        \
    } while (0)

#define BFSR_ERROR(...) BFSR_LOG(::bfsr::LogLevel::kError, __VA_ARGS__)
#define BFSR_WARN(...) BFSR_LOG(::bfsr::LogLevel::kWarn, __VA_ARGS__)
#define BFSR_INFO(...) BFSR_LOG(::bfsr::LogLevel::kInfo, __VA_ARGS__)
#define BFSR_DEBUG(...) BFSR_LOG(::bfsr::LogLevel::kDebug, __VA_ARGS__)
#define BFSR_TRACE(...) BFSR_LOG(::bfsr::LogLevel::kTrace, __VA_ARGS__)

}  // namespace bfsr
