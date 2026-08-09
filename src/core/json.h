// beamng-fsr — a small, allocation-conservative JSON reader/writer.
//
// Why not a third-party library: the mod ships as a DLL loaded into a running
// game, the schema is a few dozen scalars, and the project brief asks to avoid
// unnecessary dependencies. This parser is total — it never throws and never
// aborts; malformed input yields an Error and the caller keeps its defaults.
#pragma once

#include <cstdint>
#include <map>
#include <memory>
#include <string>
#include <vector>

#include "core/result.h"

namespace bfsr::json {

class Value;
using Object = std::map<std::string, Value>;
using Array = std::vector<Value>;

enum class Type { kNull, kBool, kNumber, kString, kArray, kObject };

class Value {
public:
    Value() : type_(Type::kNull) {}
    Value(bool v) : type_(Type::kBool), bool_(v) {}
    Value(double v) : type_(Type::kNumber), number_(v) {}
    Value(int v) : type_(Type::kNumber), number_(static_cast<double>(v)) {}
    Value(const char* v) : type_(Type::kString), string_(v) {}
    Value(std::string v) : type_(Type::kString), string_(std::move(v)) {}
    Value(Array v) : type_(Type::kArray), array_(std::move(v)) {}
    Value(Object v) : type_(Type::kObject), object_(std::move(v)) {}

    Type type() const noexcept { return type_; }
    bool is_null() const noexcept { return type_ == Type::kNull; }
    bool is_object() const noexcept { return type_ == Type::kObject; }
    bool is_array() const noexcept { return type_ == Type::kArray; }

    /// Typed accessors. Each returns `fallback` when the node is absent or of
    /// the wrong type — the config layer relies on this to survive a
    /// hand-edited file with, say, a string where a number belongs.
    bool AsBool(bool fallback = false) const;
    double AsNumber(double fallback = 0.0) const;
    std::string AsString(const std::string& fallback = {}) const;

    const Array& AsArray() const;
    const Object& AsObject() const;

    /// Object member lookup; returns a null Value when missing.
    const Value& operator[](const std::string& key) const;
    bool Contains(const std::string& key) const;

    void Set(const std::string& key, Value value);
    void Push(Value value);

    static Value MakeObject() { return Value(Object{}); }
    static Value MakeArray() { return Value(Array{}); }

    std::string Serialise(int indent = 2) const;

private:
    void SerialiseInto(std::string& out, int indent, int depth) const;

    Type type_;
    bool bool_ = false;
    double number_ = 0.0;
    std::string string_;
    Array array_;
    Object object_;
};

/// Parses `text`. On failure the Error message includes a byte offset.
Result<Value> Parse(const std::string& text);

/// Reads and parses a file. Missing file -> ErrorCode::kIoError.
Result<Value> ParseFile(const std::string& path);

/// Serialises and writes atomically where the platform allows (write to
/// `path + ".tmp"` then rename), so a reader never observes a half-written file.
Status WriteFile(const std::string& path, const Value& value);

}  // namespace bfsr::json
