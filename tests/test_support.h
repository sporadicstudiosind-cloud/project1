// beamng-fsr — a 100-line test harness.
//
// The project has one external runtime dependency (AMD's signed DLLs) and no
// build-time ones; adding a test framework just to run assertions would be the
// only third-party build dependency in the tree.
#pragma once

#include <cmath>
#include <cstdio>
#include <functional>
#include <string>
#include <vector>

namespace bfsr::test {

struct Case {
    std::string name;
    std::function<void()> body;
};

inline std::vector<Case>& Registry() {
    static std::vector<Case> cases;
    return cases;
}

struct Registrar {
    Registrar(const char* name, std::function<void()> body) {
        Registry().push_back(Case{name, std::move(body)});
    }
};

struct Failure {
    std::string message;
};

inline void Fail(const char* file, int line, const std::string& message) {
    throw Failure{std::string(file) + ":" + std::to_string(line) + ": " + message};
}

int RunAll();

}  // namespace bfsr::test

#define BFSR_TEST(name)                                                     \
    static void name();                                                     \
    static ::bfsr::test::Registrar registrar_##name(#name, name);           \
    static void name()

#define CHECK(condition)                                                    \
    do {                                                                    \
        if (!(condition)) {                                                 \
            ::bfsr::test::Fail(__FILE__, __LINE__, "CHECK(" #condition ")"); \
        }                                                                   \
    } while (0)

#define CHECK_EQ(actual, expected)                                          \
    do {                                                                    \
        const auto& actual_value = (actual);                                \
        const auto& expected_value = (expected);                            \
        if (!(actual_value == expected_value)) {                            \
            ::bfsr::test::Fail(__FILE__, __LINE__,                          \
                               "CHECK_EQ(" #actual ", " #expected ")");     \
        }                                                                   \
    } while (0)

#define CHECK_STR_EQ(actual, expected)                                      \
    do {                                                                    \
        const std::string actual_value = (actual);                          \
        const std::string expected_value = (expected);                      \
        if (actual_value != expected_value) {                               \
            ::bfsr::test::Fail(__FILE__, __LINE__,                          \
                               std::string("CHECK_STR_EQ(" #actual ") got '") + \
                                   actual_value + "' want '" + expected_value + "'"); \
        }                                                                   \
    } while (0)

#define CHECK_NEAR(actual, expected, tolerance)                             \
    do {                                                                    \
        const double actual_value = static_cast<double>(actual);            \
        const double expected_value = static_cast<double>(expected);        \
        if (std::fabs(actual_value - expected_value) > (tolerance)) {       \
            ::bfsr::test::Fail(__FILE__, __LINE__,                          \
                               std::string("CHECK_NEAR(" #actual ") got ") + \
                                   std::to_string(actual_value) + " want " + \
                                   std::to_string(expected_value));         \
        }                                                                   \
    } while (0)
