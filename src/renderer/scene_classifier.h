// beamng-fsr — deciding which of the game's textures are depth and motion
// vectors.
//
// This is the one heuristic component in the project, and it exists because
// BeamNG exposes no supported way to hand a native module its G-buffer (see
// docs/feasibility.md). The rules below are deliberately conservative: when
// the evidence is ambiguous the classifier reports *nothing found* rather than
// guessing, because feeding FSR the wrong texture produces a confidently wrong
// image, which is worse than not running at all.
//
// Kept free of Direct3D types so it can be tested on any machine.
#pragma once

#include <cstdint>
#include <string>
#include <vector>

#include "fsr/quality.h"

namespace bfsr::renderer {

/// What the D3D12 observation layer saw about one texture over a frame.
struct ResourceObservation {
    /// Opaque identity (the ID3D12Resource pointer on Windows).
    uint64_t id = 0;
    uint32_t width = 0;
    uint32_t height = 0;

    /// Format classification, computed by the platform layer.
    bool depth_format = false;
    bool motion_vector_format = false;

    /// Creation flags.
    bool allows_depth_stencil = false;
    bool allows_render_target = false;
    bool allows_unordered_access = false;

    /// How the texture was actually used this frame.
    uint32_t bound_as_depth_stencil = 0;
    uint32_t bound_as_render_target = 0;
    /// Draw calls recorded while the texture was bound. The scene depth buffer
    /// accumulates far more of these than, say, a shadow-map slice that shares
    /// its format.
    uint32_t draws_while_bound = 0;

    /// Set for anything we created or that belongs to the swapchain, so the
    /// classifier can never select its own scratch texture as "the game's
    /// depth buffer".
    bool owned_by_mod = false;
};

struct SceneInputClassification {
    bool found_depth = false;
    bool found_motion_vectors = false;
    uint64_t depth_id = 0;
    uint64_t motion_vector_id = 0;
    fsr::Extent render_size;
    /// Human-readable explanation, surfaced in the log and the debug overlay.
    /// Always populated, including on success.
    std::string report;
};

/// Picks the scene depth buffer and motion-vector target.
///
/// `expected_render_size` is the swapchain size: BeamNG has no internal render
/// scale, so its scene targets are the size of the back buffer. Candidates of
/// other sizes (shadow maps, reflection probes, half-res effects) are rejected
/// on that basis alone, which removes most of the ambiguity for free.
SceneInputClassification ClassifySceneInputs(const std::vector<ResourceObservation>& observations,
                                             fsr::Extent expected_render_size);

}  // namespace bfsr::renderer
