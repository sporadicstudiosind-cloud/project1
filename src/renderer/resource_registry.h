// beamng-fsr — observing the game's Direct3D 12 resources.
//
// FSR needs the scene's depth buffer and motion vectors. BeamNG documents both
// to its own Lua PostEffect system (#prepass[Depth] and #VelocityBuffer) but
// exposes no way to hand either to a native module, and its Lua sandbox denies
// ffi.load, so no Lua mod can pass a pointer out. Observing the D3D12 stream is
// the only remaining channel; see docs/feasibility.md for why the alternatives
// do not work.
//
// The registry records what textures exist and how they were used, and
// scene_classifier.cpp turns that into a decision - or into an explicit
// "cannot tell", which disables upscaling rather than guessing.
#pragma once

#include <windows.h>

#include <d3d12.h>

#include <mutex>
#include <unordered_map>
#include <vector>

#include "fsr/quality.h"
#include "renderer/scene_classifier.h"

namespace bfsr::renderer {

/// Process-wide registry. One per process; the D3D12 vtables it hooks are
/// shared by every object of their class.
class ResourceRegistry {
public:
    static ResourceRegistry& Instance();

    /// Installs the device-side hooks. Safe to call repeatedly.
    void AttachToDevice(ID3D12Device* device);
    bool attached() const { return attached_; }

    /// Marks a resource as ours so the classifier can never choose it.
    void MarkOwnedByMod(ID3D12Resource* resource);
    void ForgetResource(ID3D12Resource* resource);

    /// Called from the present path: classifies the frame's observations and
    /// then clears the per-frame usage counters.
    SceneInputClassification ClassifyAndResetFrame(fsr::Extent render_size);

    /// Looks up a classified id. Returns nullptr when the resource has since
    /// been released.
    ID3D12Resource* Lookup(uint64_t id);

    // --- called from the hooks ------------------------------------------
    void OnResourceCreated(ID3D12Resource* resource, const D3D12_RESOURCE_DESC& desc);
    void OnRenderTargetsBound(UINT render_target_count,
                              const D3D12_CPU_DESCRIPTOR_HANDLE* render_targets,
                              const D3D12_CPU_DESCRIPTOR_HANDLE* depth_stencil);
    void OnDraw();
    void OnResourceBarrier(UINT count, const D3D12_RESOURCE_BARRIER* barriers);

    /// Last state we saw a resource transition into, so FSR can be told the
    /// truth about the resources it is handed.
    D3D12_RESOURCE_STATES StateOf(uint64_t id);
    void OnCommandListCreated(ID3D12GraphicsCommandList* command_list);

    /// Descriptor-handle bookkeeping: OMSetRenderTargets receives descriptor
    /// handles, not resources, so we remember which resource each view was
    /// created for.
    void OnRenderTargetViewCreated(ID3D12Resource* resource, D3D12_CPU_DESCRIPTOR_HANDLE handle);
    void OnDepthStencilViewCreated(ID3D12Resource* resource, D3D12_CPU_DESCRIPTOR_HANDLE handle);

private:
    struct Entry {
        ResourceObservation observation;
        D3D12_RESOURCE_DESC desc{};
        D3D12_RESOURCE_STATES state = D3D12_RESOURCE_STATE_COMMON;
    };

    std::mutex mutex_;
    bool attached_ = false;
    std::unordered_map<uint64_t, Entry> resources_;
    std::unordered_map<uint64_t, uint64_t> render_target_views_;
    std::unordered_map<uint64_t, uint64_t> depth_stencil_views_;

    /// The resources bound right now, so draw calls can be attributed.
    std::vector<uint64_t> bound_render_targets_;
    uint64_t bound_depth_ = 0;
};

}  // namespace bfsr::renderer
