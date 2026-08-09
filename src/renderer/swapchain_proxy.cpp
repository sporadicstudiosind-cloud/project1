#include "renderer/swapchain_proxy.h"

#include "core/log.h"
#include "fsr/format_map.h"
#include "renderer/mod_instance.h"
#include "renderer/present_pipeline.h"
#include "renderer/resource_registry.h"

namespace bfsr::renderer {
namespace {

/// Number of consecutive frames FSR may decline before we give up and put the
/// swapchain back to the render resolution, which restores plain BeamNG
/// rendering for the rest of the session.
constexpr int kFailuresBeforeFallback = 60;

}  // namespace

HRESULT SwapChainProxy::Create(IDXGISwapChain1* real_swapchain, ID3D12Device* device,
                               ID3D12CommandQueue* queue, fsr::Extent render_size,
                               fsr::Extent output_size, SwapChainProxy** out) {
    if (real_swapchain == nullptr || device == nullptr || queue == nullptr || out == nullptr) {
        return E_INVALIDARG;
    }
    DXGI_SWAP_CHAIN_DESC1 desc{};
    if (FAILED(real_swapchain->GetDesc1(&desc))) return E_FAIL;

    auto* proxy = new SwapChainProxy();
    proxy->real_ = real_swapchain;
    proxy->real_->AddRef();
    proxy->device_ = device;
    proxy->device_->AddRef();
    proxy->queue_ = queue;
    proxy->queue_->AddRef();
    proxy->render_size_ = render_size;
    proxy->output_size_ = output_size;
    proxy->format_ = desc.Format;
    proxy->buffer_count_ = desc.BufferCount;

    const HRESULT created = proxy->CreateGameBuffers();
    if (FAILED(created)) {
        proxy->Release();
        return created;
    }

    proxy->pipeline_ = std::make_unique<PresentPipeline>(device, queue, real_swapchain,
                                                         render_size, output_size);
    const Status initialised = proxy->pipeline_->Initialise();
    if (!initialised) {
        BFSR_ERROR("could not start the FSR pipeline: %s",
                   initialised.error().Describe().c_str());
        proxy->Release();
        return E_FAIL;
    }

    proxy->SetUpFrameGeneration(queue);

    *out = proxy;
    return S_OK;
}

void SwapChainProxy::SetUpFrameGeneration(ID3D12CommandQueue* queue) {
    ModInstance& mod = ModInstance::Instance();
    const Settings& settings = mod.settings();
    if (!settings.enabled || settings.frame_generation.selection == FrameGenSelection::kOff ||
        !mod.runtime().loaded()) {
        return;
    }
    if (!mod.capabilities().AnyFrameGenerationUsable()) {
        BFSR_ERROR("frame generation unavailable: %s",
                   mod.capabilities().frame_generation_fsr3.reason.c_str());
        return;
    }

    // AMD's frame-generation swapchain replaces the swapchain object: it takes
    // over presentation so it can pace generated frames between real ones. It
    // is given the *real* swapchain, which the game never sees.
    IDXGISwapChain4* swapchain4 = nullptr;
    if (FAILED(real_->QueryInterface(__uuidof(IDXGISwapChain4),
                                     reinterpret_cast<void**>(&swapchain4))) ||
        swapchain4 == nullptr) {
        BFSR_ERROR("frame generation needs IDXGISwapChain4, which this swapchain does not offer");
        return;
    }

    fsr::FrameGeneratorCreateInfo info;
    info.device = device_;
    info.present_queue = queue;
    info.swapchain = &swapchain4;
    info.display_size = output_size_;
    info.max_render_size = render_size_;
    info.back_buffer_ffx_format = fsr::ToFfxSurfaceFormat(format_);
    info.hdr = mod.renderer_info().hdr_output;
    info.depth_inverted = settings.depth.inverted;
    info.depth_infinite = settings.depth.infinite_far_plane;
    info.async_workloads = settings.frame_generation.async_compute;
    info.debug_checking = settings.debug.ffx_debug_checking;
    switch (settings.frame_generation.selection) {
        case FrameGenSelection::kFsr3: info.request = fsr::ProviderRequest::kFsr3; break;
        case FrameGenSelection::kFsr4: info.request = fsr::ProviderRequest::kFsr4; break;
        default: info.request = fsr::ProviderRequest::kAuto; break;
    }

    auto created = fsr::CreateFfxFrameGenerator(mod.runtime(), info, settings);
    if (!created) {
        BFSR_ERROR("frame generation could not start: %s", created.error().Describe().c_str());
        swapchain4->Release();
        return;
    }

    // On success the wrap call handed back AMD's swapchain in place of ours;
    // from here on every Present goes through it.
    IDXGISwapChain1* replacement = nullptr;
    if (SUCCEEDED(swapchain4->QueryInterface(__uuidof(IDXGISwapChain1),
                                             reinterpret_cast<void**>(&replacement)))) {
        real_->Release();
        real_ = replacement;
    }
    swapchain4->Release();

    pipeline_->SetFrameGenerator(std::move(created.value()));
    BFSR_INFO("frame generation engaged; presentation is now paced by the FSR swapchain");
}

SwapChainProxy::~SwapChainProxy() {
    pipeline_.reset();
    ReleaseGameBuffers();
    if (queue_ != nullptr) queue_->Release();
    if (device_ != nullptr) device_->Release();
    if (real_ != nullptr) real_->Release();
}

HRESULT SwapChainProxy::CreateGameBuffers() {
    ReleaseGameBuffers();
    game_buffers_.resize(buffer_count_, nullptr);

    D3D12_HEAP_PROPERTIES heap{};
    heap.Type = D3D12_HEAP_TYPE_DEFAULT;

    D3D12_RESOURCE_DESC desc{};
    desc.Dimension = D3D12_RESOURCE_DIMENSION_TEXTURE2D;
    desc.Width = render_size_.width;
    desc.Height = render_size_.height;
    desc.DepthOrArraySize = 1;
    desc.MipLevels = 1;
    desc.Format = format_;
    desc.SampleDesc.Count = 1;
    desc.Layout = D3D12_TEXTURE_LAYOUT_UNKNOWN;
    // The game treats these as swapchain back buffers, so they must be render
    // targets; FSR reads them, and a UAV flag keeps a compute-side copy path
    // available without another allocation.
    desc.Flags = D3D12_RESOURCE_FLAG_ALLOW_RENDER_TARGET;

    for (UINT i = 0; i < buffer_count_; ++i) {
        const HRESULT created = device_->CreateCommittedResource(
            &heap, D3D12_HEAP_FLAG_NONE, &desc, D3D12_RESOURCE_STATE_PRESENT, nullptr,
            __uuidof(ID3D12Resource), reinterpret_cast<void**>(&game_buffers_[i]));
        if (FAILED(created)) {
            BFSR_ERROR("could not create back buffer %u at %ux%u (hr 0x%08lx)", i,
                       render_size_.width, render_size_.height, static_cast<unsigned long>(created));
            return created;
        }
        // Never let the scene classifier mistake our own buffers for the
        // game's render targets.
        ResourceRegistry::Instance().MarkOwnedByMod(game_buffers_[i]);
    }
    return S_OK;
}

void SwapChainProxy::ReleaseGameBuffers() {
    for (ID3D12Resource* buffer : game_buffers_) {
        if (buffer != nullptr) {
            ResourceRegistry::Instance().ForgetResource(buffer);
            buffer->Release();
        }
    }
    game_buffers_.clear();
}

ID3D12Resource* SwapChainProxy::GameBackBuffer(UINT index) const {
    return index < game_buffers_.size() ? game_buffers_[index] : nullptr;
}

// --------------------------------------------------------------------------
// IUnknown
// --------------------------------------------------------------------------

HRESULT SwapChainProxy::QueryInterface(REFIID riid, void** object) {
    if (object == nullptr) return E_POINTER;
    if (riid == __uuidof(IUnknown) || riid == __uuidof(IDXGIObject) ||
        riid == __uuidof(IDXGIDeviceSubObject) || riid == __uuidof(IDXGISwapChain) ||
        riid == __uuidof(IDXGISwapChain1) || riid == __uuidof(IDXGISwapChain2) ||
        riid == __uuidof(IDXGISwapChain3) || riid == __uuidof(IDXGISwapChain4)) {
        AddRef();
        *object = static_cast<IDXGISwapChain4*>(this);
        return S_OK;
    }
    // Anything we do not implement is answered by the real swapchain, so
    // vendor extensions keep working.
    return real_->QueryInterface(riid, object);
}

ULONG SwapChainProxy::AddRef() { return static_cast<ULONG>(::InterlockedIncrement(&references_)); }

ULONG SwapChainProxy::Release() {
    const LONG remaining = ::InterlockedDecrement(&references_);
    if (remaining == 0) delete this;
    return static_cast<ULONG>(remaining);
}

// --------------------------------------------------------------------------
// The interesting overrides
// --------------------------------------------------------------------------

HRESULT SwapChainProxy::GetBuffer(UINT index, REFIID riid, void** surface) {
    if (surface == nullptr) return E_POINTER;
    // The game must see *our* textures: they are what it renders into, at the
    // render resolution.
    if (index >= game_buffers_.size() || game_buffers_[index] == nullptr) return E_INVALIDARG;
    return game_buffers_[index]->QueryInterface(riid, surface);
}

UINT SwapChainProxy::GetCurrentBackBufferIndex() { return frame_index_; }

HRESULT SwapChainProxy::GetDesc(DXGI_SWAP_CHAIN_DESC* desc) {
    const HRESULT result = real_->GetDesc(desc);
    if (SUCCEEDED(result) && desc != nullptr) {
        // Report the size the game asked for; it sizes viewports and scissor
        // rectangles from this and must not learn about the output resolution.
        desc->BufferDesc.Width = render_size_.width;
        desc->BufferDesc.Height = render_size_.height;
    }
    return result;
}

HRESULT SwapChainProxy::GetDesc1(DXGI_SWAP_CHAIN_DESC1* desc) {
    const HRESULT result = real_->GetDesc1(desc);
    if (SUCCEEDED(result) && desc != nullptr) {
        desc->Width = render_size_.width;
        desc->Height = render_size_.height;
    }
    return result;
}

HRESULT SwapChainProxy::Present(UINT sync_interval, UINT flags) {
    return Present1(sync_interval, flags, nullptr);
}

HRESULT SwapChainProxy::Present1(UINT sync_interval, UINT flags,
                                 const DXGI_PRESENT_PARAMETERS* parameters) {
    std::lock_guard<std::mutex> lock(mutex_);
    ModInstance& mod = ModInstance::Instance();

    if (mod.shutting_down()) {
        return real_->Present1(sync_interval, flags, parameters);
    }

    IDXGISwapChain3* swapchain3 = nullptr;
    UINT real_index = 0;
    if (SUCCEEDED(real_->QueryInterface(__uuidof(IDXGISwapChain3),
                                        reinterpret_cast<void**>(&swapchain3)))) {
        real_index = swapchain3->GetCurrentBackBufferIndex();
        swapchain3->Release();
    }

    ID3D12Resource* output = nullptr;
    real_->GetBuffer(real_index, __uuidof(ID3D12Resource), reinterpret_cast<void**>(&output));

    bool upscaled = false;
    if (output != nullptr && pipeline_ != nullptr) {
        upscaled = pipeline_->ExecuteFrame(game_buffers_[frame_index_], output);
    }
    if (output != nullptr) output->Release();

    if (!upscaled) {
        ++consecutive_failures_;
        if (consecutive_failures_ == kFailuresBeforeFallback) {
            // Give up cleanly rather than presenting frames FSR never wrote:
            // put the real swapchain back to the render resolution so the game
            // is exactly where it would have been without this module.
            BFSR_ERROR(
                "FSR produced no output for %d consecutive frames; returning the swapchain to "
                "%ux%u and presenting BeamNG's own frames unchanged",
                kFailuresBeforeFallback, render_size_.width, render_size_.height);
            fallback_ = true;
            real_->ResizeBuffers(buffer_count_, render_size_.width, render_size_.height, format_,
                                 0);
        }
    } else {
        consecutive_failures_ = 0;
    }

    const HRESULT result = real_->Present1(sync_interval, flags, parameters);
    frame_index_ = (frame_index_ + 1) % static_cast<UINT>(game_buffers_.size());
    return result;
}

HRESULT SwapChainProxy::ResizeBuffers(UINT buffer_count, UINT width, UINT height,
                                      DXGI_FORMAT format, UINT flags) {
    std::lock_guard<std::mutex> lock(mutex_);
    // The game is telling us its render resolution changed. The output
    // resolution is ours to decide, so the ratio is preserved.
    const double ratio_x = render_size_.width > 0
                               ? static_cast<double>(output_size_.width) / render_size_.width
                               : 1.0;
    const double ratio_y = render_size_.height > 0
                               ? static_cast<double>(output_size_.height) / render_size_.height
                               : 1.0;

    if (width != 0) render_size_.width = width;
    if (height != 0) render_size_.height = height;
    if (format != DXGI_FORMAT_UNKNOWN) format_ = format;
    if (buffer_count != 0) buffer_count_ = buffer_count;

    output_size_.width = static_cast<uint32_t>(render_size_.width * ratio_x);
    output_size_.height = static_cast<uint32_t>(render_size_.height * ratio_y);

    pipeline_.reset();
    ReleaseGameBuffers();

    const HRESULT resized = real_->ResizeBuffers(
        buffer_count_, fallback_ ? render_size_.width : output_size_.width,
        fallback_ ? render_size_.height : output_size_.height, format_, flags);
    if (FAILED(resized)) return resized;

    const HRESULT created = CreateGameBuffers();
    if (FAILED(created)) return created;

    frame_index_ = 0;
    pipeline_ = std::make_unique<PresentPipeline>(device_, queue_, real_, render_size_,
                                                  output_size_);
    const Status initialised = pipeline_->Initialise();
    if (!initialised) {
        BFSR_ERROR("pipeline restart after resize failed: %s",
                   initialised.error().Describe().c_str());
        pipeline_.reset();
    }
    return S_OK;
}

HRESULT SwapChainProxy::ResizeBuffers1(UINT buffer_count, UINT width, UINT height,
                                       DXGI_FORMAT format, UINT flags, const UINT* node_mask,
                                       IUnknown* const* present_queue) {
    (void)node_mask;
    (void)present_queue;
    return ResizeBuffers(buffer_count, width, height, format, flags);
}

// --------------------------------------------------------------------------
// Straight forwards
// --------------------------------------------------------------------------

#define BFSR_FORWARD(signature, call) \
    HRESULT SwapChainProxy::signature { return real_->call; }

BFSR_FORWARD(SetPrivateData(REFGUID name, UINT size, const void* data),
             SetPrivateData(name, size, data))
BFSR_FORWARD(SetPrivateDataInterface(REFGUID name, const IUnknown* unknown),
             SetPrivateDataInterface(name, unknown))
BFSR_FORWARD(GetPrivateData(REFGUID name, UINT* size, void* data),
             GetPrivateData(name, size, data))
BFSR_FORWARD(GetParent(REFIID riid, void** parent), GetParent(riid, parent))
BFSR_FORWARD(GetDevice(REFIID riid, void** device), GetDevice(riid, device))
BFSR_FORWARD(SetFullscreenState(BOOL fullscreen, IDXGIOutput* target),
             SetFullscreenState(fullscreen, target))
BFSR_FORWARD(GetFullscreenState(BOOL* fullscreen, IDXGIOutput** target),
             GetFullscreenState(fullscreen, target))
BFSR_FORWARD(ResizeTarget(const DXGI_MODE_DESC* target), ResizeTarget(target))
BFSR_FORWARD(GetContainingOutput(IDXGIOutput** output), GetContainingOutput(output))
BFSR_FORWARD(GetFrameStatistics(DXGI_FRAME_STATISTICS* stats), GetFrameStatistics(stats))
BFSR_FORWARD(GetLastPresentCount(UINT* count), GetLastPresentCount(count))
BFSR_FORWARD(GetFullscreenDesc(DXGI_SWAP_CHAIN_FULLSCREEN_DESC* desc), GetFullscreenDesc(desc))
BFSR_FORWARD(GetHwnd(HWND* hwnd), GetHwnd(hwnd))
BFSR_FORWARD(GetCoreWindow(REFIID riid, void** window), GetCoreWindow(riid, window))
BFSR_FORWARD(GetRestrictToOutput(IDXGIOutput** output), GetRestrictToOutput(output))
BFSR_FORWARD(SetBackgroundColor(const DXGI_RGBA* color), SetBackgroundColor(color))
BFSR_FORWARD(GetBackgroundColor(DXGI_RGBA* color), GetBackgroundColor(color))
BFSR_FORWARD(SetRotation(DXGI_MODE_ROTATION rotation), SetRotation(rotation))
BFSR_FORWARD(GetRotation(DXGI_MODE_ROTATION* rotation), GetRotation(rotation))

#undef BFSR_FORWARD

BOOL SwapChainProxy::IsTemporaryMonoSupported() { return real_->IsTemporaryMonoSupported(); }

#define BFSR_FORWARD2(signature, call) \
    HRESULT SwapChainProxy::signature { return AsSwapChain2()->call; }

namespace {
template <typename T>
T* QueryOrNull(IDXGISwapChain1* swapchain) {
    T* result = nullptr;
    swapchain->QueryInterface(__uuidof(T), reinterpret_cast<void**>(&result));
    if (result != nullptr) result->Release();  // borrow: the swapchain outlives the call
    return result;
}
}  // namespace

HRESULT SwapChainProxy::SetSourceSize(UINT width, UINT height) {
    IDXGISwapChain2* swapchain2 = QueryOrNull<IDXGISwapChain2>(real_);
    return swapchain2 != nullptr ? swapchain2->SetSourceSize(width, height) : E_NOINTERFACE;
}

HRESULT SwapChainProxy::GetSourceSize(UINT* width, UINT* height) {
    IDXGISwapChain2* swapchain2 = QueryOrNull<IDXGISwapChain2>(real_);
    return swapchain2 != nullptr ? swapchain2->GetSourceSize(width, height) : E_NOINTERFACE;
}

HRESULT SwapChainProxy::SetMaximumFrameLatency(UINT max_latency) {
    IDXGISwapChain2* swapchain2 = QueryOrNull<IDXGISwapChain2>(real_);
    return swapchain2 != nullptr ? swapchain2->SetMaximumFrameLatency(max_latency) : E_NOINTERFACE;
}

HRESULT SwapChainProxy::GetMaximumFrameLatency(UINT* max_latency) {
    IDXGISwapChain2* swapchain2 = QueryOrNull<IDXGISwapChain2>(real_);
    return swapchain2 != nullptr ? swapchain2->GetMaximumFrameLatency(max_latency) : E_NOINTERFACE;
}

HANDLE SwapChainProxy::GetFrameLatencyWaitableObject() {
    IDXGISwapChain2* swapchain2 = QueryOrNull<IDXGISwapChain2>(real_);
    return swapchain2 != nullptr ? swapchain2->GetFrameLatencyWaitableObject() : nullptr;
}

HRESULT SwapChainProxy::SetMatrixTransform(const DXGI_MATRIX_3X2_F* matrix) {
    IDXGISwapChain2* swapchain2 = QueryOrNull<IDXGISwapChain2>(real_);
    return swapchain2 != nullptr ? swapchain2->SetMatrixTransform(matrix) : E_NOINTERFACE;
}

HRESULT SwapChainProxy::GetMatrixTransform(DXGI_MATRIX_3X2_F* matrix) {
    IDXGISwapChain2* swapchain2 = QueryOrNull<IDXGISwapChain2>(real_);
    return swapchain2 != nullptr ? swapchain2->GetMatrixTransform(matrix) : E_NOINTERFACE;
}

HRESULT SwapChainProxy::CheckColorSpaceSupport(DXGI_COLOR_SPACE_TYPE space, UINT* support) {
    IDXGISwapChain3* swapchain3 = QueryOrNull<IDXGISwapChain3>(real_);
    return swapchain3 != nullptr ? swapchain3->CheckColorSpaceSupport(space, support)
                                 : E_NOINTERFACE;
}

HRESULT SwapChainProxy::SetColorSpace1(DXGI_COLOR_SPACE_TYPE space) {
    IDXGISwapChain3* swapchain3 = QueryOrNull<IDXGISwapChain3>(real_);
    if (swapchain3 == nullptr) return E_NOINTERFACE;
    const HRESULT result = swapchain3->SetColorSpace1(space);
    if (SUCCEEDED(result)) {
        // The colour space is how we learn the output is HDR; FSR has to be
        // told, because it changes how the colour input is interpreted.
        const bool hdr = space == DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020 ||
                         space == DXGI_COLOR_SPACE_RGB_FULL_G10_NONE_P709;
        ModInstance::Instance().renderer_info().hdr_output = hdr;
        BFSR_INFO("swapchain colour space set to %d (HDR: %s)", static_cast<int>(space),
                  hdr ? "yes" : "no");
    }
    return result;
}

HRESULT SwapChainProxy::SetHDRMetaData(DXGI_HDR_METADATA_TYPE type, UINT size, void* meta_data) {
    IDXGISwapChain4* swapchain4 = QueryOrNull<IDXGISwapChain4>(real_);
    return swapchain4 != nullptr ? swapchain4->SetHDRMetaData(type, size, meta_data)
                                 : E_NOINTERFACE;
}

}  // namespace bfsr::renderer
