#include "renderer/resource_registry.h"

#include "core/log.h"
#include "fsr/format_map.h"
#include "renderer/vtable_hook.h"

namespace bfsr::renderer {
namespace {

// ---------------------------------------------------------------------------
// Vtable slot indices.
//
// A COM vtable follows the declaration order of the interface and its bases,
// which is part of the ABI and does not change between Windows releases. The
// counts below are spelled out so a reader can check them against d3d12.h.
//
// ID3D12Device: IUnknown{QueryInterface, AddRef, Release} = 0..2,
//   ID3D12Object{GetPrivateData, SetPrivateData, SetPrivateDataInterface,
//   SetName} = 3..6, then GetNodeCount(7), CreateCommandQueue(8),
//   CreateCommandAllocator(9), CreateGraphicsPipelineState(10),
//   CreateComputePipelineState(11), CreateCommandList(12),
//   CheckFeatureSupport(13), CreateDescriptorHeap(14),
//   GetDescriptorHandleIncrementSize(15), CreateRootSignature(16),
//   CreateConstantBufferView(17), CreateShaderResourceView(18),
//   CreateUnorderedAccessView(19), CreateRenderTargetView(20),
//   CreateDepthStencilView(21), CreateSampler(22), CopyDescriptors(23),
//   CopyDescriptorsSimple(24), GetResourceAllocationInfo(25),
//   GetCustomHeapProperties(26), CreateCommittedResource(27).
constexpr size_t kDeviceCreateCommandList = 12;
constexpr size_t kDeviceCreateRenderTargetView = 20;
constexpr size_t kDeviceCreateDepthStencilView = 21;
constexpr size_t kDeviceCreateCommittedResource = 27;

// ID3D12GraphicsCommandList: IUnknown = 0..2, ID3D12Object = 3..6,
//   ID3D12DeviceChild{GetDevice} = 7, ID3D12CommandList{GetType} = 8,
//   then Close(9), Reset(10), ClearState(11), DrawInstanced(12),
//   DrawIndexedInstanced(13), ... , SOSetTargets(45), OMSetRenderTargets(46).
constexpr size_t kCommandListDrawInstanced = 12;
constexpr size_t kCommandListDrawIndexedInstanced = 13;
constexpr size_t kCommandListResourceBarrier = 26;
constexpr size_t kCommandListOMSetRenderTargets = 46;

using PfnCreateCommittedResource = HRESULT(STDMETHODCALLTYPE*)(
    ID3D12Device*, const D3D12_HEAP_PROPERTIES*, D3D12_HEAP_FLAGS, const D3D12_RESOURCE_DESC*,
    D3D12_RESOURCE_STATES, const D3D12_CLEAR_VALUE*, REFIID, void**);
using PfnCreateCommandList = HRESULT(STDMETHODCALLTYPE*)(ID3D12Device*, UINT,
                                                         D3D12_COMMAND_LIST_TYPE,
                                                         ID3D12CommandAllocator*,
                                                         ID3D12PipelineState*, REFIID, void**);
using PfnCreateRenderTargetView = void(STDMETHODCALLTYPE*)(ID3D12Device*, ID3D12Resource*,
                                                           const D3D12_RENDER_TARGET_VIEW_DESC*,
                                                           D3D12_CPU_DESCRIPTOR_HANDLE);
using PfnCreateDepthStencilView = void(STDMETHODCALLTYPE*)(ID3D12Device*, ID3D12Resource*,
                                                           const D3D12_DEPTH_STENCIL_VIEW_DESC*,
                                                           D3D12_CPU_DESCRIPTOR_HANDLE);
using PfnOMSetRenderTargets = void(STDMETHODCALLTYPE*)(ID3D12GraphicsCommandList*, UINT,
                                                       const D3D12_CPU_DESCRIPTOR_HANDLE*, BOOL,
                                                       const D3D12_CPU_DESCRIPTOR_HANDLE*);
using PfnDrawInstanced = void(STDMETHODCALLTYPE*)(ID3D12GraphicsCommandList*, UINT, UINT, UINT,
                                                  UINT);
using PfnDrawIndexedInstanced = void(STDMETHODCALLTYPE*)(ID3D12GraphicsCommandList*, UINT, UINT,
                                                         UINT, INT, UINT);
using PfnResourceBarrier = void(STDMETHODCALLTYPE*)(ID3D12GraphicsCommandList*, UINT,
                                                    const D3D12_RESOURCE_BARRIER*);

PfnCreateCommittedResource g_create_committed_resource = nullptr;
PfnCreateCommandList g_create_command_list = nullptr;
PfnCreateRenderTargetView g_create_render_target_view = nullptr;
PfnCreateDepthStencilView g_create_depth_stencil_view = nullptr;
PfnOMSetRenderTargets g_om_set_render_targets = nullptr;
PfnDrawInstanced g_draw_instanced = nullptr;
PfnDrawIndexedInstanced g_draw_indexed_instanced = nullptr;
PfnResourceBarrier g_resource_barrier = nullptr;
bool g_command_list_hooked = false;

HRESULT STDMETHODCALLTYPE CreateCommittedResourceHook(
    ID3D12Device* device, const D3D12_HEAP_PROPERTIES* heap, D3D12_HEAP_FLAGS heap_flags,
    const D3D12_RESOURCE_DESC* desc, D3D12_RESOURCE_STATES state,
    const D3D12_CLEAR_VALUE* clear, REFIID riid, void** resource) {
    const HRESULT result = g_create_committed_resource(device, heap, heap_flags, desc, state,
                                                       clear, riid, resource);
    if (SUCCEEDED(result) && resource != nullptr && *resource != nullptr && desc != nullptr &&
        desc->Dimension == D3D12_RESOURCE_DIMENSION_TEXTURE2D) {
        ResourceRegistry::Instance().OnResourceCreated(
            static_cast<ID3D12Resource*>(*resource), *desc);
    }
    return result;
}

HRESULT STDMETHODCALLTYPE CreateCommandListHook(ID3D12Device* device, UINT node_mask,
                                                D3D12_COMMAND_LIST_TYPE type,
                                                ID3D12CommandAllocator* allocator,
                                                ID3D12PipelineState* state, REFIID riid,
                                                void** command_list) {
    const HRESULT result =
        g_create_command_list(device, node_mask, type, allocator, state, riid, command_list);
    if (SUCCEEDED(result) && command_list != nullptr && *command_list != nullptr &&
        type == D3D12_COMMAND_LIST_TYPE_DIRECT) {
        ResourceRegistry::Instance().OnCommandListCreated(
            static_cast<ID3D12GraphicsCommandList*>(*command_list));
    }
    return result;
}

void STDMETHODCALLTYPE CreateRenderTargetViewHook(ID3D12Device* device, ID3D12Resource* resource,
                                                  const D3D12_RENDER_TARGET_VIEW_DESC* desc,
                                                  D3D12_CPU_DESCRIPTOR_HANDLE handle) {
    g_create_render_target_view(device, resource, desc, handle);
    ResourceRegistry::Instance().OnRenderTargetViewCreated(resource, handle);
}

void STDMETHODCALLTYPE CreateDepthStencilViewHook(ID3D12Device* device, ID3D12Resource* resource,
                                                  const D3D12_DEPTH_STENCIL_VIEW_DESC* desc,
                                                  D3D12_CPU_DESCRIPTOR_HANDLE handle) {
    g_create_depth_stencil_view(device, resource, desc, handle);
    ResourceRegistry::Instance().OnDepthStencilViewCreated(resource, handle);
}

void STDMETHODCALLTYPE OMSetRenderTargetsHook(ID3D12GraphicsCommandList* command_list, UINT count,
                                              const D3D12_CPU_DESCRIPTOR_HANDLE* render_targets,
                                              BOOL single_handle,
                                              const D3D12_CPU_DESCRIPTOR_HANDLE* depth_stencil) {
    g_om_set_render_targets(command_list, count, render_targets, single_handle, depth_stencil);
    // With a single contiguous range we only know the first handle; treating it
    // as one target is enough, because the velocity buffer is never selected on
    // the strength of a partial observation alone.
    ResourceRegistry::Instance().OnRenderTargetsBound(single_handle ? (count > 0 ? 1u : 0u) : count,
                                                      render_targets, depth_stencil);
}

void STDMETHODCALLTYPE DrawInstancedHook(ID3D12GraphicsCommandList* command_list,
                                         UINT vertex_count, UINT instance_count,
                                         UINT start_vertex, UINT start_instance) {
    g_draw_instanced(command_list, vertex_count, instance_count, start_vertex, start_instance);
    ResourceRegistry::Instance().OnDraw();
}

void STDMETHODCALLTYPE DrawIndexedInstancedHook(ID3D12GraphicsCommandList* command_list,
                                                UINT index_count, UINT instance_count,
                                                UINT start_index, INT base_vertex,
                                                UINT start_instance) {
    g_draw_indexed_instanced(command_list, index_count, instance_count, start_index, base_vertex,
                             start_instance);
    ResourceRegistry::Instance().OnDraw();
}

void STDMETHODCALLTYPE ResourceBarrierHook(ID3D12GraphicsCommandList* command_list, UINT count,
                                           const D3D12_RESOURCE_BARRIER* barriers) {
    g_resource_barrier(command_list, count, barriers);
    ResourceRegistry::Instance().OnResourceBarrier(count, barriers);
}

uint64_t HandleKey(D3D12_CPU_DESCRIPTOR_HANDLE handle) {
    return static_cast<uint64_t>(handle.ptr);
}

uint64_t ResourceKey(ID3D12Resource* resource) {
    return reinterpret_cast<uint64_t>(resource);
}

}  // namespace

ResourceRegistry& ResourceRegistry::Instance() {
    static ResourceRegistry instance;
    return instance;
}

void ResourceRegistry::AttachToDevice(ID3D12Device* device) {
    std::lock_guard<std::mutex> lock(mutex_);
    if (attached_ || device == nullptr) return;

    g_create_committed_resource = reinterpret_cast<PfnCreateCommittedResource>(
        HookVtableSlot(device, kDeviceCreateCommittedResource,
                       reinterpret_cast<void*>(&CreateCommittedResourceHook)));
    g_create_command_list = reinterpret_cast<PfnCreateCommandList>(HookVtableSlot(
        device, kDeviceCreateCommandList, reinterpret_cast<void*>(&CreateCommandListHook)));
    g_create_render_target_view = reinterpret_cast<PfnCreateRenderTargetView>(
        HookVtableSlot(device, kDeviceCreateRenderTargetView,
                       reinterpret_cast<void*>(&CreateRenderTargetViewHook)));
    g_create_depth_stencil_view = reinterpret_cast<PfnCreateDepthStencilView>(
        HookVtableSlot(device, kDeviceCreateDepthStencilView,
                       reinterpret_cast<void*>(&CreateDepthStencilViewHook)));

    attached_ = g_create_committed_resource != nullptr && g_create_command_list != nullptr &&
                g_create_render_target_view != nullptr && g_create_depth_stencil_view != nullptr;
    BFSR_INFO("resource observation %s", attached_ ? "installed" : "could NOT be installed");
}

void ResourceRegistry::OnCommandListCreated(ID3D12GraphicsCommandList* command_list) {
    std::lock_guard<std::mutex> lock(mutex_);
    if (g_command_list_hooked || command_list == nullptr) return;
    // Every ID3D12GraphicsCommandList of the same type shares one vtable, so a
    // single install covers all of the game's command lists.
    g_draw_instanced = reinterpret_cast<PfnDrawInstanced>(HookVtableSlot(
        command_list, kCommandListDrawInstanced, reinterpret_cast<void*>(&DrawInstancedHook)));
    g_draw_indexed_instanced = reinterpret_cast<PfnDrawIndexedInstanced>(
        HookVtableSlot(command_list, kCommandListDrawIndexedInstanced,
                       reinterpret_cast<void*>(&DrawIndexedInstancedHook)));
    g_om_set_render_targets = reinterpret_cast<PfnOMSetRenderTargets>(
        HookVtableSlot(command_list, kCommandListOMSetRenderTargets,
                       reinterpret_cast<void*>(&OMSetRenderTargetsHook)));
    g_resource_barrier = reinterpret_cast<PfnResourceBarrier>(HookVtableSlot(
        command_list, kCommandListResourceBarrier, reinterpret_cast<void*>(&ResourceBarrierHook)));
    g_command_list_hooked = g_draw_instanced != nullptr && g_om_set_render_targets != nullptr &&
                            g_resource_barrier != nullptr;
    BFSR_INFO("command-list observation %s", g_command_list_hooked ? "installed" : "failed");
}

void ResourceRegistry::OnResourceCreated(ID3D12Resource* resource,
                                         const D3D12_RESOURCE_DESC& desc) {
    std::lock_guard<std::mutex> lock(mutex_);
    Entry entry;
    entry.desc = desc;
    entry.observation.id = ResourceKey(resource);
    entry.observation.width = static_cast<uint32_t>(desc.Width);
    entry.observation.height = static_cast<uint32_t>(desc.Height);
    entry.observation.depth_format = fsr::IsDepthFormat(desc.Format);
    entry.observation.motion_vector_format = fsr::IsMotionVectorCandidateFormat(desc.Format);
    entry.observation.allows_depth_stencil =
        (desc.Flags & D3D12_RESOURCE_FLAG_ALLOW_DEPTH_STENCIL) != 0;
    entry.observation.allows_render_target =
        (desc.Flags & D3D12_RESOURCE_FLAG_ALLOW_RENDER_TARGET) != 0;
    entry.observation.allows_unordered_access =
        (desc.Flags & D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS) != 0;
    resources_[entry.observation.id] = entry;
}

void ResourceRegistry::MarkOwnedByMod(ID3D12Resource* resource) {
    std::lock_guard<std::mutex> lock(mutex_);
    const auto it = resources_.find(ResourceKey(resource));
    if (it != resources_.end()) it->second.observation.owned_by_mod = true;
}

void ResourceRegistry::ForgetResource(ID3D12Resource* resource) {
    std::lock_guard<std::mutex> lock(mutex_);
    resources_.erase(ResourceKey(resource));
}

void ResourceRegistry::OnRenderTargetViewCreated(ID3D12Resource* resource,
                                                 D3D12_CPU_DESCRIPTOR_HANDLE handle) {
    if (resource == nullptr) return;
    std::lock_guard<std::mutex> lock(mutex_);
    render_target_views_[HandleKey(handle)] = ResourceKey(resource);
}

void ResourceRegistry::OnDepthStencilViewCreated(ID3D12Resource* resource,
                                                 D3D12_CPU_DESCRIPTOR_HANDLE handle) {
    if (resource == nullptr) return;
    std::lock_guard<std::mutex> lock(mutex_);
    depth_stencil_views_[HandleKey(handle)] = ResourceKey(resource);
}

void ResourceRegistry::OnRenderTargetsBound(UINT render_target_count,
                                            const D3D12_CPU_DESCRIPTOR_HANDLE* render_targets,
                                            const D3D12_CPU_DESCRIPTOR_HANDLE* depth_stencil) {
    std::lock_guard<std::mutex> lock(mutex_);
    bound_render_targets_.clear();
    bound_depth_ = 0;

    for (UINT i = 0; i < render_target_count && render_targets != nullptr; ++i) {
        const auto view = render_target_views_.find(HandleKey(render_targets[i]));
        if (view == render_target_views_.end()) continue;
        bound_render_targets_.push_back(view->second);
        const auto entry = resources_.find(view->second);
        if (entry != resources_.end()) ++entry->second.observation.bound_as_render_target;
    }

    if (depth_stencil != nullptr) {
        const auto view = depth_stencil_views_.find(HandleKey(*depth_stencil));
        if (view != depth_stencil_views_.end()) {
            bound_depth_ = view->second;
            const auto entry = resources_.find(view->second);
            if (entry != resources_.end()) ++entry->second.observation.bound_as_depth_stencil;
        }
    }
}

void ResourceRegistry::OnDraw() {
    std::lock_guard<std::mutex> lock(mutex_);
    for (const uint64_t id : bound_render_targets_) {
        const auto entry = resources_.find(id);
        if (entry != resources_.end()) ++entry->second.observation.draws_while_bound;
    }
    if (bound_depth_ != 0) {
        const auto entry = resources_.find(bound_depth_);
        if (entry != resources_.end()) ++entry->second.observation.draws_while_bound;
    }
}

void ResourceRegistry::OnResourceBarrier(UINT count, const D3D12_RESOURCE_BARRIER* barriers) {
    if (barriers == nullptr) return;
    std::lock_guard<std::mutex> lock(mutex_);
    for (UINT i = 0; i < count; ++i) {
        if (barriers[i].Type != D3D12_RESOURCE_BARRIER_TYPE_TRANSITION) continue;
        const auto entry = resources_.find(ResourceKey(barriers[i].Transition.pResource));
        if (entry == resources_.end()) continue;
        // Recording the barrier as it is submitted means the state we report to
        // FSR is the state the resource will actually be in when our own
        // commands run, which is what the FidelityFX API needs to place its
        // barriers correctly.
        entry->second.state = barriers[i].Transition.StateAfter;
    }
}

D3D12_RESOURCE_STATES ResourceRegistry::StateOf(uint64_t id) {
    std::lock_guard<std::mutex> lock(mutex_);
    const auto entry = resources_.find(id);
    return entry != resources_.end() ? entry->second.state : D3D12_RESOURCE_STATE_COMMON;
}

SceneInputClassification ResourceRegistry::ClassifyAndResetFrame(fsr::Extent render_size) {
    std::vector<ResourceObservation> snapshot;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        snapshot.reserve(resources_.size());
        for (const auto& [id, entry] : resources_) snapshot.push_back(entry.observation);
    }

    const SceneInputClassification classification = ClassifySceneInputs(snapshot, render_size);

    {
        std::lock_guard<std::mutex> lock(mutex_);
        for (auto& [id, entry] : resources_) {
            entry.observation.bound_as_depth_stencil = 0;
            entry.observation.bound_as_render_target = 0;
            entry.observation.draws_while_bound = 0;
        }
        bound_render_targets_.clear();
        bound_depth_ = 0;
    }
    return classification;
}

ID3D12Resource* ResourceRegistry::Lookup(uint64_t id) {
    std::lock_guard<std::mutex> lock(mutex_);
    return resources_.count(id) != 0 ? reinterpret_cast<ID3D12Resource*>(id) : nullptr;
}

}  // namespace bfsr::renderer
