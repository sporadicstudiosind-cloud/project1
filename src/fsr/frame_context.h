// beamng-fsr — the per-frame data an upscaler / frame generator needs.
//
// Populated by the presentation layer from (a) resources discovered in the
// game's D3D12 stream and (b) camera state published by the BeamNG-side Lua
// mod. Anything the mod could not obtain is left null/zero and the
// availability flags say so — consumers must refuse to run rather than
// substitute plausible-looking values.
#pragma once

#include <cstdint>

#include "fsr/quality.h"

#if defined(_WIN32)
struct ID3D12Resource;
struct ID3D12GraphicsCommandList;
#endif

namespace bfsr::fsr {

/// Which of FSR's required and optional inputs we actually have this frame.
struct SceneInputAvailability {
    bool color = false;
    bool depth = false;
    bool motion_vectors = false;
    bool exposure = false;
    bool reactive_mask = false;
    bool transparency_mask = false;
    bool hudless_color = false;
    /// True only when the renderer is applying the sub-pixel jitter sequence we
    /// asked for. BeamNG does not expose projection jitter, so this is false in
    /// every shipping configuration — see docs/feasibility.md.
    bool camera_jitter = false;
    /// True when camera near/far/FOV arrived from the BeamNG-side mod.
    bool camera_parameters = false;

    /// FSR's temporal upscaler cannot run without these.
    bool SufficientForUpscaling() const { return color && depth && motion_vectors; }
    /// FSR frame generation needs depth + motion vectors for its prepare pass.
    bool SufficientForFrameGeneration() const { return depth && motion_vectors; }
};

/// Camera state, sourced from the BeamNG Lua bridge. Values are only used when
/// `SceneInputAvailability::camera_parameters` is set.
struct CameraState {
    float near_plane = 0.0f;
    float far_plane = 0.0f;
    float fov_vertical_radians = 0.0f;
    float position[3] = {0.0f, 0.0f, 0.0f};
    float up[3] = {0.0f, 1.0f, 0.0f};
    float right[3] = {1.0f, 0.0f, 0.0f};
    float forward[3] = {0.0f, 0.0f, 1.0f};
    /// Set when the camera teleported (map load, vehicle switch, camera-mode
    /// change) so temporal history must be thrown away.
    bool discontinuity = false;
};

#if defined(_WIN32)

/// A D3D12 resource together with the state we believe it is in. The
/// FidelityFX API needs the state so it can insert its own barriers.
struct TrackedResource {
    ID3D12Resource* resource = nullptr;
    uint32_t ffx_state = 0;  ///< one of bfsr::ffx::ResourceState
    explicit operator bool() const { return resource != nullptr; }
};

struct FrameContext {
    ID3D12GraphicsCommandList* command_list = nullptr;

    TrackedResource color;
    TrackedResource depth;
    TrackedResource motion_vectors;
    TrackedResource exposure;
    TrackedResource reactive;
    TrackedResource transparency_and_composition;
    TrackedResource output;
    TrackedResource hudless_color;

    SceneInputAvailability availability;
    CameraState camera;

    Extent render_size;
    Extent upscale_size;

    /// Sub-pixel jitter the renderer applied, in pixels. Zero when
    /// `availability.camera_jitter` is false.
    float jitter_x = 0.0f;
    float jitter_y = 0.0f;

    /// Multiplier that turns the motion-vector texture's units into pixels.
    /// For UV-space vectors this is the render size; for pixel-space vectors
    /// it is (1, 1).
    float motion_vector_scale_x = 1.0f;
    float motion_vector_scale_y = 1.0f;

    float frame_time_delta_ms = 16.6f;
    float pre_exposure = 1.0f;
    uint64_t frame_id = 0;
    bool reset_history = false;

    /// Colour-space of `color`. FSR needs to know whether it is linear.
    bool color_is_srgb_encoded = false;
    bool color_is_pq_encoded = false;
    bool hdr = false;
};

#endif  // _WIN32

}  // namespace bfsr::fsr
