#include "test_support.h"

namespace bfsr::test {

int RunAll() {
    int failures = 0;
    for (const Case& test_case : Registry()) {
        try {
            test_case.body();
            std::printf("  ok   %s\n", test_case.name.c_str());
        } catch (const Failure& failure) {
            std::printf("  FAIL %s\n       %s\n", test_case.name.c_str(),
                        failure.message.c_str());
            ++failures;
        } catch (const std::exception& error) {
            std::printf("  FAIL %s\n       unexpected exception: %s\n", test_case.name.c_str(),
                        error.what());
            ++failures;
        }
    }
    std::printf("\n%zu tests, %d failures\n", Registry().size(), failures);
    return failures == 0 ? 0 : 1;
}

}  // namespace bfsr::test

int main() {
    std::printf("beamng-fsr unit tests\n\n");
    return bfsr::test::RunAll();
}
