#include "core/log.h"

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <vector>

#if defined(_WIN32)
#include <windows.h>
#endif

namespace bfsr {
namespace {

std::string Lower(std::string text) {
    std::transform(text.begin(), text.end(), text.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return text;
}

/// Trims the build-machine path from __FILE__ so log lines stay readable and
/// do not leak the absolute path the binary happened to be built from.
const char* ShortFile(const char* path) {
    const char* slash = std::strrchr(path, '/');
    const char* backslash = std::strrchr(path, '\\');
    const char* last = slash > backslash ? slash : backslash;
    return last ? last + 1 : path;
}

std::string Timestamp() {
    using clock = std::chrono::system_clock;
    const auto now = clock::now();
    const auto secs = clock::to_time_t(now);
    const auto millis =
        std::chrono::duration_cast<std::chrono::milliseconds>(now.time_since_epoch()).count() % 1000;
    std::tm tm_value{};
#if defined(_WIN32)
    localtime_s(&tm_value, &secs);
#else
    localtime_r(&secs, &tm_value);
#endif
    char buffer[32];
    std::snprintf(buffer, sizeof(buffer), "%02d:%02d:%02d.%03d", tm_value.tm_hour, tm_value.tm_min,
                  tm_value.tm_sec, static_cast<int>(millis));
    return buffer;
}

}  // namespace

const char* ToString(LogLevel level) noexcept {
    switch (level) {
        case LogLevel::kOff: return "off";
        case LogLevel::kError: return "error";
        case LogLevel::kWarn: return "warn";
        case LogLevel::kInfo: return "info";
        case LogLevel::kDebug: return "debug";
        case LogLevel::kTrace: return "trace";
    }
    return "info";
}

LogLevel ParseLogLevel(const std::string& text, LogLevel fallback) {
    const std::string value = Lower(text);
    if (value == "off" || value == "none" || value == "silent") return LogLevel::kOff;
    if (value == "error") return LogLevel::kError;
    if (value == "warn" || value == "warning") return LogLevel::kWarn;
    if (value == "info") return LogLevel::kInfo;
    if (value == "debug") return LogLevel::kDebug;
    if (value == "trace" || value == "verbose") return LogLevel::kTrace;
    return fallback;
}

Logger& Logger::Instance() {
    static Logger instance;
    return instance;
}

void Logger::Open(const std::string& path, LogLevel level) {
    std::lock_guard<std::mutex> lock(mutex_);
    if (stream_.is_open()) stream_.close();
    stream_.open(path, std::ios::out | std::ios::trunc);
    level_ = level;
}

void Logger::SetLevel(LogLevel level) {
    std::lock_guard<std::mutex> lock(mutex_);
    level_ = level;
}

LogLevel Logger::level() const {
    std::lock_guard<std::mutex> lock(mutex_);
    return level_;
}

void Logger::SetDebuggerMirror(bool enabled) {
    std::lock_guard<std::mutex> lock(mutex_);
    mirror_to_debugger_ = enabled;
}

void Logger::Write(LogLevel level, const char* file, int line, const char* fmt, ...) {
    std::vector<char> buffer(512);
    for (;;) {
        va_list args;
        va_start(args, fmt);
        const int written = std::vsnprintf(buffer.data(), buffer.size(), fmt, args);
        va_end(args);
        if (written < 0) return;
        if (static_cast<size_t>(written) < buffer.size()) break;
        buffer.resize(static_cast<size_t>(written) + 1);
    }

    char prefix[128];
    std::snprintf(prefix, sizeof(prefix), "[%s] [%-5s] [%s:%d] ", Timestamp().c_str(),
                  ToString(level), ShortFile(file), line);
    Emit(level, std::string(prefix) + buffer.data());
}

void Logger::Emit(LogLevel level, const std::string& line) {
    std::lock_guard<std::mutex> lock(mutex_);
    if (stream_.is_open()) {
        stream_ << line << '\n';
        // Flushed eagerly: a GPU hang or driver TDR must not cost us the log
        // lines that explain what we were doing at the time.
        stream_.flush();
    }
#if defined(_WIN32)
    if (mirror_to_debugger_) {
        OutputDebugStringA((line + "\n").c_str());
    }
#endif
    if (level <= LogLevel::kWarn) {
        ring_[ring_head_] = line;
        ring_head_ = (ring_head_ + 1) % kRingCapacity;
        if (ring_count_ < kRingCapacity) ++ring_count_;
    }
}

std::string Logger::TailForStatus() const {
    std::lock_guard<std::mutex> lock(mutex_);
    std::string out;
    const int start = (ring_head_ - ring_count_ + kRingCapacity) % kRingCapacity;
    for (int i = 0; i < ring_count_; ++i) {
        out += ring_[(start + i) % kRingCapacity];
        out += '\n';
    }
    return out;
}

}  // namespace bfsr
