#include "renderer/scene_classifier.h"

#include <algorithm>

namespace bfsr::renderer {
namespace {

/// A candidate plus the score used to rank it.
struct Scored {
    const ResourceObservation* observation = nullptr;
    uint32_t score = 0;
};

/// Returns the winner only when it is unambiguously ahead. `margin` is the
/// factor by which the best score must beat the runner-up; anything closer is
/// treated as "we cannot tell", which is the safe answer.
const ResourceObservation* PickUnambiguous(std::vector<Scored>& candidates, float margin,
                                           std::string* why) {
    if (candidates.empty()) {
        *why = "no candidate matched";
        return nullptr;
    }
    std::sort(candidates.begin(), candidates.end(),
              [](const Scored& lhs, const Scored& rhs) { return lhs.score > rhs.score; });
    if (candidates.front().score == 0) {
        *why = "candidates existed but none was ever used for drawing";
        return nullptr;
    }
    if (candidates.size() >= 2) {
        const float best = static_cast<float>(candidates[0].score);
        const float second = static_cast<float>(candidates[1].score);
        if (second > 0.0f && best < second * margin) {
            *why = "ambiguous: " + std::to_string(candidates.size()) +
                   " candidates with comparable usage (" + std::to_string(candidates[0].score) +
                   " vs " + std::to_string(candidates[1].score) + ")";
            return nullptr;
        }
    }
    *why = "selected by draw-call weight (" + std::to_string(candidates.front().score) + ")";
    return candidates.front().observation;
}

}  // namespace

SceneInputClassification ClassifySceneInputs(const std::vector<ResourceObservation>& observations,
                                             fsr::Extent expected_render_size) {
    SceneInputClassification result;
    result.render_size = expected_render_size;

    if (!expected_render_size.valid()) {
        result.report = "render size unknown; cannot classify scene inputs";
        return result;
    }

    std::vector<Scored> depth_candidates;
    std::vector<Scored> motion_candidates;

    for (const ResourceObservation& observation : observations) {
        if (observation.owned_by_mod) continue;
        if (observation.width != expected_render_size.width ||
            observation.height != expected_render_size.height) {
            continue;
        }

        if (observation.depth_format && observation.allows_depth_stencil &&
            observation.bound_as_depth_stencil > 0) {
            depth_candidates.push_back(
                Scored{&observation, observation.draws_while_bound});
        }

        // A motion-vector target is a colour render target of a two-channel
        // float format. It must not also be a depth surface.
        if (observation.motion_vector_format && observation.allows_render_target &&
            !observation.allows_depth_stencil && observation.bound_as_render_target > 0) {
            motion_candidates.push_back(
                Scored{&observation, observation.draws_while_bound});
        }
    }

    std::string depth_why;
    // The scene depth buffer dominates draw counts, so a 2x margin is enough
    // to separate it from anything else at the same resolution.
    if (const ResourceObservation* depth = PickUnambiguous(depth_candidates, 2.0f, &depth_why)) {
        result.found_depth = true;
        result.depth_id = depth->id;
    }

    std::string motion_why;
    // Velocity is written by a narrower set of passes, so the margin is
    // tighter; ties still fail closed.
    if (const ResourceObservation* motion =
            PickUnambiguous(motion_candidates, 1.5f, &motion_why)) {
        result.found_motion_vectors = true;
        result.motion_vector_id = motion->id;
    }

    result.report = "depth: " + depth_why + "; motion vectors: " + motion_why;
    return result;
}

}  // namespace bfsr::renderer
