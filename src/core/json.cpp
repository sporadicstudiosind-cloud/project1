#include "core/json.h"

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <sstream>

namespace bfsr::json {
namespace {

const Value& NullValue() {
    static const Value kNull;
    return kNull;
}

void AppendEscaped(std::string& out, const std::string& text) {
    out += '"';
    for (const char raw : text) {
        const unsigned char c = static_cast<unsigned char>(raw);
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            case '\b': out += "\\b"; break;
            case '\f': out += "\\f"; break;
            default:
                if (c < 0x20) {
                    char buf[8];
                    std::snprintf(buf, sizeof(buf), "\\u%04x", c);
                    out += buf;
                } else {
                    out += raw;
                }
        }
    }
    out += '"';
}

/// Encodes a Unicode code point as UTF-8. Used by the \uXXXX escape handler.
void AppendUtf8(std::string& out, uint32_t cp) {
    if (cp <= 0x7F) {
        out += static_cast<char>(cp);
    } else if (cp <= 0x7FF) {
        out += static_cast<char>(0xC0 | (cp >> 6));
        out += static_cast<char>(0x80 | (cp & 0x3F));
    } else if (cp <= 0xFFFF) {
        out += static_cast<char>(0xE0 | (cp >> 12));
        out += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
        out += static_cast<char>(0x80 | (cp & 0x3F));
    } else {
        out += static_cast<char>(0xF0 | (cp >> 18));
        out += static_cast<char>(0x80 | ((cp >> 12) & 0x3F));
        out += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
        out += static_cast<char>(0x80 | (cp & 0x3F));
    }
}

class Parser {
public:
    explicit Parser(const std::string& text) : text_(text) {}

    Result<Value> Run() {
        SkipWhitespace();
        Result<Value> root = ParseValue(0);
        if (!root) return root;
        SkipWhitespace();
        if (pos_ != text_.size()) return Fail("trailing content after top-level value");
        return root;
    }

private:
    static constexpr int kMaxDepth = 64;

    Error MakeError(const std::string& what) const {
        return Error(ErrorCode::kParseError,
                     what + " (at byte " + std::to_string(pos_) + ")");
    }
    Result<Value> Fail(const std::string& what) const { return MakeError(what); }

    void SkipWhitespace() {
        while (pos_ < text_.size()) {
            const char c = text_[pos_];
            if (c == ' ' || c == '\t' || c == '\n' || c == '\r') {
                ++pos_;
            } else if (c == '/' && pos_ + 1 < text_.size() && text_[pos_ + 1] == '/') {
                // Line comments are not standard JSON, but the configuration
                // file is meant to be hand-edited and documented in place.
                while (pos_ < text_.size() && text_[pos_] != '\n') ++pos_;
            } else {
                return;
            }
        }
    }

    bool Consume(char expected) {
        if (pos_ < text_.size() && text_[pos_] == expected) {
            ++pos_;
            return true;
        }
        return false;
    }

    Result<Value> ParseValue(int depth) {
        if (depth > kMaxDepth) return Fail("nesting too deep");
        if (pos_ >= text_.size()) return Fail("unexpected end of input");
        switch (text_[pos_]) {
            case '{': return ParseObject(depth);
            case '[': return ParseArray(depth);
            case '"': {
                Result<std::string> str = ParseString();
                if (!str) return str.error();
                return Value(str.value());
            }
            case 't':
                if (text_.compare(pos_, 4, "true") == 0) { pos_ += 4; return Value(true); }
                return Fail("invalid literal");
            case 'f':
                if (text_.compare(pos_, 5, "false") == 0) { pos_ += 5; return Value(false); }
                return Fail("invalid literal");
            case 'n':
                if (text_.compare(pos_, 4, "null") == 0) { pos_ += 4; return Value(); }
                return Fail("invalid literal");
            default: return ParseNumber();
        }
    }

    Result<Value> ParseObject(int depth) {
        ++pos_;  // '{'
        Object object;
        SkipWhitespace();
        if (Consume('}')) return Value(std::move(object));
        for (;;) {
            SkipWhitespace();
            if (pos_ >= text_.size() || text_[pos_] != '"') return Fail("expected object key");
            Result<std::string> key = ParseString();
            if (!key) return key.error();
            SkipWhitespace();
            if (!Consume(':')) return Fail("expected ':' after object key");
            SkipWhitespace();
            Result<Value> member = ParseValue(depth + 1);
            if (!member) return member;
            object[key.value()] = member.value();
            SkipWhitespace();
            if (Consume(',')) continue;
            if (Consume('}')) return Value(std::move(object));
            return Fail("expected ',' or '}' in object");
        }
    }

    Result<Value> ParseArray(int depth) {
        ++pos_;  // '['
        Array array;
        SkipWhitespace();
        if (Consume(']')) return Value(std::move(array));
        for (;;) {
            SkipWhitespace();
            Result<Value> element = ParseValue(depth + 1);
            if (!element) return element;
            array.push_back(element.value());
            SkipWhitespace();
            if (Consume(',')) continue;
            if (Consume(']')) return Value(std::move(array));
            return Fail("expected ',' or ']' in array");
        }
    }

    Result<std::string> ParseString() {
        ++pos_;  // opening quote
        std::string out;
        while (pos_ < text_.size()) {
            const char c = text_[pos_++];
            if (c == '"') return out;
            if (c != '\\') {
                out += c;
                continue;
            }
            if (pos_ >= text_.size()) break;
            const char esc = text_[pos_++];
            switch (esc) {
                case '"': out += '"'; break;
                case '\\': out += '\\'; break;
                case '/': out += '/'; break;
                case 'n': out += '\n'; break;
                case 'r': out += '\r'; break;
                case 't': out += '\t'; break;
                case 'b': out += '\b'; break;
                case 'f': out += '\f'; break;
                case 'u': {
                    if (pos_ + 4 > text_.size()) return MakeError("truncated \\u escape");
                    const uint32_t cp = static_cast<uint32_t>(
                        std::strtoul(text_.substr(pos_, 4).c_str(), nullptr, 16));
                    pos_ += 4;
                    AppendUtf8(out, cp);
                    break;
                }
                default: return MakeError("invalid escape sequence");
            }
        }
        return MakeError("unterminated string");
    }

    Result<Value> ParseNumber() {
        const size_t start = pos_;
        if (pos_ < text_.size() && (text_[pos_] == '-' || text_[pos_] == '+')) ++pos_;
        bool any_digit = false;
        while (pos_ < text_.size() && std::isdigit(static_cast<unsigned char>(text_[pos_]))) {
            ++pos_;
            any_digit = true;
        }
        if (pos_ < text_.size() && text_[pos_] == '.') {
            ++pos_;
            while (pos_ < text_.size() && std::isdigit(static_cast<unsigned char>(text_[pos_]))) {
                ++pos_;
                any_digit = true;
            }
        }
        if (any_digit && pos_ < text_.size() && (text_[pos_] == 'e' || text_[pos_] == 'E')) {
            ++pos_;
            if (pos_ < text_.size() && (text_[pos_] == '-' || text_[pos_] == '+')) ++pos_;
            while (pos_ < text_.size() && std::isdigit(static_cast<unsigned char>(text_[pos_]))) ++pos_;
        }
        if (!any_digit) return Fail("expected a value");
        return Value(std::strtod(text_.substr(start, pos_ - start).c_str(), nullptr));
    }

    const std::string& text_;
    size_t pos_ = 0;
};

}  // namespace

bool Value::AsBool(bool fallback) const {
    if (type_ == Type::kBool) return bool_;
    if (type_ == Type::kNumber) return number_ != 0.0;
    return fallback;
}

double Value::AsNumber(double fallback) const {
    if (type_ == Type::kNumber) return number_;
    if (type_ == Type::kBool) return bool_ ? 1.0 : 0.0;
    return fallback;
}

std::string Value::AsString(const std::string& fallback) const {
    return type_ == Type::kString ? string_ : fallback;
}

const Array& Value::AsArray() const {
    static const Array kEmpty;
    return type_ == Type::kArray ? array_ : kEmpty;
}

const Object& Value::AsObject() const {
    static const Object kEmpty;
    return type_ == Type::kObject ? object_ : kEmpty;
}

const Value& Value::operator[](const std::string& key) const {
    if (type_ != Type::kObject) return NullValue();
    const auto it = object_.find(key);
    return it == object_.end() ? NullValue() : it->second;
}

bool Value::Contains(const std::string& key) const {
    return type_ == Type::kObject && object_.find(key) != object_.end();
}

void Value::Set(const std::string& key, Value value) {
    if (type_ != Type::kObject) {
        type_ = Type::kObject;
        object_.clear();
    }
    object_[key] = std::move(value);
}

void Value::Push(Value value) {
    if (type_ != Type::kArray) {
        type_ = Type::kArray;
        array_.clear();
    }
    array_.push_back(std::move(value));
}

std::string Value::Serialise(int indent) const {
    std::string out;
    SerialiseInto(out, indent, 0);
    out += '\n';
    return out;
}

void Value::SerialiseInto(std::string& out, int indent, int depth) const {
    const std::string pad(static_cast<size_t>(indent * (depth + 1)), ' ');
    const std::string pad_close(static_cast<size_t>(indent * depth), ' ');
    const char* newline = indent > 0 ? "\n" : "";

    switch (type_) {
        case Type::kNull: out += "null"; break;
        case Type::kBool: out += bool_ ? "true" : "false"; break;
        case Type::kNumber: {
            if (std::isfinite(number_)) {
                char buf[32];
                if (number_ == std::floor(number_) && std::fabs(number_) < 1e15) {
                    std::snprintf(buf, sizeof(buf), "%lld", static_cast<long long>(number_));
                } else {
                    std::snprintf(buf, sizeof(buf), "%.6g", number_);
                }
                out += buf;
            } else {
                // JSON has no NaN/Infinity; emit null rather than invalid text.
                out += "null";
            }
            break;
        }
        case Type::kString: AppendEscaped(out, string_); break;
        case Type::kArray: {
            if (array_.empty()) { out += "[]"; break; }
            out += '[';
            out += newline;
            for (size_t i = 0; i < array_.size(); ++i) {
                out += pad;
                array_[i].SerialiseInto(out, indent, depth + 1);
                if (i + 1 < array_.size()) out += ',';
                out += newline;
            }
            out += pad_close;
            out += ']';
            break;
        }
        case Type::kObject: {
            if (object_.empty()) { out += "{}"; break; }
            out += '{';
            out += newline;
            size_t index = 0;
            for (const auto& [key, value] : object_) {
                out += pad;
                AppendEscaped(out, key);
                out += indent > 0 ? ": " : ":";
                value.SerialiseInto(out, indent, depth + 1);
                if (++index < object_.size()) out += ',';
                out += newline;
            }
            out += pad_close;
            out += '}';
            break;
        }
    }
}

Result<Value> Parse(const std::string& text) { return Parser(text).Run(); }

Result<Value> ParseFile(const std::string& path) {
    std::ifstream stream(path, std::ios::in | std::ios::binary);
    if (!stream) {
        return Error(ErrorCode::kIoError, "cannot open '" + path + "'");
    }
    std::ostringstream buffer;
    buffer << stream.rdbuf();
    return Parse(buffer.str());
}

Status WriteFile(const std::string& path, const Value& value) {
    const std::string temp = path + ".tmp";
    {
        std::ofstream stream(temp, std::ios::out | std::ios::trunc | std::ios::binary);
        if (!stream) return Status::Fail(ErrorCode::kIoError, "cannot write '" + temp + "'");
        stream << value.Serialise();
        if (!stream) return Status::Fail(ErrorCode::kIoError, "write failed for '" + temp + "'");
    }
    std::remove(path.c_str());
    if (std::rename(temp.c_str(), path.c_str()) != 0) {
        return Status::Fail(ErrorCode::kIoError, "cannot replace '" + path + "'");
    }
    return Status::Ok();
}

}  // namespace bfsr::json
