#include "renderer/scene_classifier.h"
#include "test_support.h"

using namespace bfsr;
using namespace bfsr::renderer;

namespace {

const fsr::Extent kRenderSize{2560, 1440};

ResourceObservation Depth(uint64_t id, uint32_t draws, fsr::Extent size = kRenderSize) {
    ResourceObservation observation;
    observation.id = id;
    observation.width = size.width;
    observation.height = size.height;
    observation.depth_format = true;
    observation.allows_depth_stencil = true;
    observation.bound_as_depth_stencil = 1;
    observation.draws_while_bound = draws;
    return observation;
}

ResourceObservation Velocity(uint64_t id, uint32_t draws, fsr::Extent size = kRenderSize) {
    ResourceObservation observation;
    observation.id = id;
    observation.width = size.width;
    observation.height = size.height;
    observation.motion_vector_format = true;
    observation.allows_render_target = true;
    observation.bound_as_render_target = 1;
    observation.draws_while_bound = draws;
    return observation;
}

}  // namespace

BFSR_TEST(ClassifierFindsTheObviousPair) {
    const auto result = ClassifySceneInputs({Depth(1, 5000), Velocity(2, 3000)}, kRenderSize);
    CHECK(result.found_depth);
    CHECK(result.found_motion_vectors);
    CHECK_EQ(result.depth_id, uint64_t{1});
    CHECK_EQ(result.motion_vector_id, uint64_t{2});
}

BFSR_TEST(ClassifierIgnoresWrongSizedTargets) {
    // Shadow maps and reflection probes share formats with the scene buffers
    // but never share the back-buffer resolution.
    const auto result = ClassifySceneInputs(
        {Depth(1, 9000, fsr::Extent{2048, 2048}), Depth(2, 4000), Velocity(3, 2000)}, kRenderSize);
    CHECK(result.found_depth);
    CHECK_EQ(result.depth_id, uint64_t{2});
}

BFSR_TEST(ClassifierFailsClosedOnAmbiguity) {
    // Two same-size depth buffers with similar draw counts: refusing is the
    // correct answer, because picking wrong produces confidently bad frames.
    const auto result = ClassifySceneInputs({Depth(1, 4000), Depth(2, 3900)}, kRenderSize);
    CHECK(!result.found_depth);
    CHECK(result.report.find("ambiguous") != std::string::npos);
}

BFSR_TEST(ClassifierAcceptsAClearWinner) {
    const auto result = ClassifySceneInputs({Depth(1, 8000), Depth(2, 100)}, kRenderSize);
    CHECK(result.found_depth);
    CHECK_EQ(result.depth_id, uint64_t{1});
}

BFSR_TEST(ClassifierIgnoresUnusedResources) {
    ResourceObservation unused = Depth(1, 0);
    unused.bound_as_depth_stencil = 0;
    const auto result = ClassifySceneInputs({unused}, kRenderSize);
    CHECK(!result.found_depth);
}

BFSR_TEST(ClassifierNeverSelectsItsOwnTextures) {
    ResourceObservation ours = Depth(1, 9999);
    ours.owned_by_mod = true;
    const auto result = ClassifySceneInputs({ours, Depth(2, 500)}, kRenderSize);
    CHECK(result.found_depth);
    CHECK_EQ(result.depth_id, uint64_t{2});
}

BFSR_TEST(ClassifierRejectsDepthSurfaceAsMotionVectors) {
    ResourceObservation both = Velocity(1, 5000);
    both.allows_depth_stencil = true;
    const auto result = ClassifySceneInputs({both}, kRenderSize);
    CHECK(!result.found_motion_vectors);
}

BFSR_TEST(ClassifierHandlesUnknownRenderSize) {
    const auto result = ClassifySceneInputs({Depth(1, 100)}, fsr::Extent{0, 0});
    CHECK(!result.found_depth);
    CHECK(!result.found_motion_vectors);
    CHECK(!result.report.empty());
}

BFSR_TEST(ClassifierAlwaysExplainsItself) {
    const auto found = ClassifySceneInputs({Depth(1, 5000), Velocity(2, 3000)}, kRenderSize);
    CHECK(found.report.find("depth:") != std::string::npos);
    CHECK(found.report.find("motion vectors:") != std::string::npos);
    const auto empty = ClassifySceneInputs({}, kRenderSize);
    CHECK(!empty.report.empty());
}
