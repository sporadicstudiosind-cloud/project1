#include "core/json.h"
#include "test_support.h"

using namespace bfsr;

BFSR_TEST(JsonParsesScalarsAndNesting) {
    const auto parsed = json::Parse(R"({
        "a": 1, "b": -2.5, "c": true, "d": null, "e": "text",
        "f": [1, 2, {"g": "h"}]
    })");
    CHECK(parsed.ok());
    const json::Value& root = parsed.value();
    CHECK_NEAR(root["a"].AsNumber(), 1.0, 1e-9);
    CHECK_NEAR(root["b"].AsNumber(), -2.5, 1e-9);
    CHECK(root["c"].AsBool());
    CHECK(root["d"].is_null());
    CHECK_STR_EQ(root["e"].AsString(), "text");
    CHECK_EQ(root["f"].AsArray().size(), size_t{3});
    CHECK_STR_EQ(root["f"].AsArray()[2]["g"].AsString(), "h");
}

BFSR_TEST(JsonRejectsMalformedInput) {
    CHECK(!json::Parse("{").ok());
    CHECK(!json::Parse("{\"a\":}").ok());
    CHECK(!json::Parse("{\"a\":1,}").ok());
    CHECK(!json::Parse("[1 2]").ok());
    CHECK(!json::Parse("{} trailing").ok());
    CHECK(!json::Parse("\"unterminated").ok());
    CHECK(!json::Parse("tru").ok());
    CHECK(!json::Parse("").ok());
}

BFSR_TEST(JsonGuardsAgainstUnboundedNesting) {
    // A hand-edited or hostile config must not blow the stack.
    std::string deep;
    for (int i = 0; i < 200; ++i) deep += "[";
    for (int i = 0; i < 200; ++i) deep += "]";
    const auto parsed = json::Parse(deep);
    CHECK(!parsed.ok());
    CHECK_EQ(parsed.error().code(), ErrorCode::kParseError);
}

BFSR_TEST(JsonHandlesEscapesAndComments) {
    const auto parsed = json::Parse("{\n // a comment\n \"s\": \"a\\nb\\t\\\"c\\\"\\u00e9\" }");
    CHECK(parsed.ok());
    const std::string value = parsed.value()["s"].AsString();
    CHECK_STR_EQ(value, "a\nb\t\"c\"\xc3\xa9");
}

BFSR_TEST(JsonAccessorsFallBackOnTypeMismatch) {
    const auto parsed = json::Parse(R"({"n": "not a number", "b": [1]})");
    CHECK(parsed.ok());
    CHECK_NEAR(parsed.value()["n"].AsNumber(7.0), 7.0, 1e-9);
    CHECK(!parsed.value()["b"].AsBool(false));
    CHECK_STR_EQ(parsed.value()["missing"].AsString("fallback"), "fallback");
}

BFSR_TEST(JsonRoundTrips) {
    json::Value root = json::Value::MakeObject();
    root.Set("name", "beamng-fsr");
    root.Set("count", 3);
    root.Set("ratio", 1.5);
    root.Set("on", true);
    json::Value nested = json::Value::MakeObject();
    nested.Set("inner", "x\"y");
    root.Set("nested", nested);

    const auto reparsed = json::Parse(root.Serialise());
    CHECK(reparsed.ok());
    CHECK_STR_EQ(reparsed.value()["name"].AsString(), "beamng-fsr");
    CHECK_NEAR(reparsed.value()["count"].AsNumber(), 3.0, 1e-9);
    CHECK_NEAR(reparsed.value()["ratio"].AsNumber(), 1.5, 1e-9);
    CHECK(reparsed.value()["on"].AsBool());
    CHECK_STR_EQ(reparsed.value()["nested"]["inner"].AsString(), "x\"y");
}
