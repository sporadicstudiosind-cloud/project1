#include "renderer/dxgi_proxy.h"

#include <d3d12.h>

#include "core/log.h"
#include "fsr/format_map.h"
#include "renderer/mod_instance.h"
#include "renderer/resource_registry.h"
#include "renderer/swapchain_proxy.h"
#include "renderer/vtable_hook.h"

namespace bfsr::renderer {
namespace {

// IDXGIFactory vtable order: IUnknown{QueryInterface, AddRef, Release} = 0..2,
// IDXGIObject{SetPrivateData, SetPrivateDataInterface, GetPrivateData,
// GetParent} = 3..6, IDXGIFactory{EnumAdapters(7), MakeWindowAssociation(8),
// GetWindowAssociation(9), CreateSwapChain(10), CreateSoftwareAdapter(11)},
// IDXGIFactory1{EnumAdapters1(12), IsCurrent(13)},
// IDXGIFactory2{IsWindowedStereoEnabled(14), CreateSwapChainForHwnd(15), ...}.
constexpr size_t kFactoryCreateSwapChain = 10;
constexpr size_t kFactory2CreateSwapChainForHwnd = 15;

using PfnCreateSwapChain = HRESULT(STDMETHODCALLTYPE*)(IDXGIFactory*, IUnknown*,
                                                       DXGI_SWAP_CHAIN_DESC*, IDXGISwapChain**);
using PfnCreateSwapChainForHwnd = HRESULT(STDMETHODCALLTYPE*)(
    IDXGIFactory2*, IUnknown*, HWND, const DXGI_SWAP_CHAIN_DESC1*,
    const DXGI_SWAP_CHAIN_FULLSCREEN_DESC*, IDXGIOutput*, IDXGISwapChain1**);

PfnCreateSwapChain g_create_swapchain = nullptr;
PfnCreateSwapChainForHwnd g_create_swapchain_for_hwnd = nullptr;
bool g_hooks_installed = false;

/// The resolution the finished frame should be presented at: the user's
/// override if they set one, otherwise the resolution of the monitor the game
/// window is on.
fsr::Extent DecideOutputSize(HWND hwnd, fsr::Extent render_size) {
    const Settings& settings = ModInstance::Instance().settings();
    if (settings.output_width != 0 && settings.output_height != 0) {
        return fsr::Extent{settings.output_width, settings.output_height};
    }
    if (hwnd != nullptr) {
        HMONITOR monitor = ::MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        MONITORINFO info{};
        info.cbSize = sizeof(info);
        if (::GetMonitorInfoA(monitor, &info)) {
            const LONG width = info.rcMonitor.right - info.rcMonitor.left;
            const LONG height = info.rcMonitor.bottom - info.rcMonitor.top;
            if (width > 0 && height > 0) {
                return fsr::Extent{static_cast<uint32_t>(width), static_cast<uint32_t>(height)};
            }
        }
    }
    return render_size;
}

/// A D3D12 swapchain is created against a command queue, not a device.
ID3D12CommandQueue* AsCommandQueue(IUnknown* device_or_queue) {
    if (device_or_queue == nullptr) return nullptr;
    ID3D12CommandQueue* queue = nullptr;
    device_or_queue->QueryInterface(__uuidof(ID3D12CommandQueue),
                                    reinterpret_cast<void**>(&queue));
    return queue;  // caller releases
}

/// Decides whether wrapping is worthwhile and, if so, builds the proxy.
/// Returns nullptr to mean "leave the game on its own swapchain", which is
/// always a safe outcome.
IDXGISwapChain1* MaybeWrap(IDXGISwapChain1* real, IUnknown* device_or_queue,
                           fsr::Extent render_size, fsr::Extent output_size) {
    ID3D12CommandQueue* queue = AsCommandQueue(device_or_queue);
    if (queue == nullptr) {
        BFSR_INFO("swapchain created against a non-D3D12 device; leaving it untouched");
        return nullptr;
    }

    ID3D12Device* device = nullptr;
    queue->GetDevice(__uuidof(ID3D12Device), reinterpret_cast<void**>(&device));
    if (device == nullptr) {
        queue->Release();
        return nullptr;
    }

    ModInstance& mod = ModInstance::Instance();
    ResourceRegistry::Instance().AttachToDevice(device);

    IDXGIAdapter* adapter = nullptr;
    IDXGIFactory* parent = nullptr;
    if (SUCCEEDED(real->GetParent(__uuidof(IDXGIFactory), reinterpret_cast<void**>(&parent))) &&
        parent != nullptr) {
        const LUID luid = device->GetAdapterLuid();
        IDXGIFactory4* factory4 = nullptr;
        if (SUCCEEDED(parent->QueryInterface(__uuidof(IDXGIFactory4),
                                             reinterpret_cast<void**>(&factory4)))) {
            factory4->EnumAdapterByLuid(luid, __uuidof(IDXGIAdapter),
                                        reinterpret_cast<void**>(&adapter));
            factory4->Release();
        }
        parent->Release();
    }
    mod.OnDeviceKnown(device, adapter);
    if (adapter != nullptr) adapter->Release();

    const hw::CapabilityMatrix& capabilities = mod.capabilities();
    IDXGISwapChain1* result = nullptr;

    if (!mod.settings().enabled) {
        BFSR_INFO("beamng-fsr is disabled in configuration; swapchain left untouched");
    } else if (mod.settings().upscaler == UpscalerSelection::kOff) {
        BFSR_INFO("upscaling is off; swapchain left untouched");
    } else if (!capabilities.AnyUpscalingUsable()) {
        BFSR_ERROR("no usable upscaler: %s", capabilities.upscaling_fsr3.reason.c_str());
    } else if (output_size.width <= render_size.width &&
               output_size.height <= render_size.height) {
        // Nothing to upscale to. Rather than pretend, say so: the user needs
        // to lower BeamNG's resolution for FSR to have anything to do.
        BFSR_INFO(
            "BeamNG is already rendering at the output resolution (%ux%u); FSR upscaling has "
            "nothing to do. Set BeamNG's resolution to the render resolution shown in the mod's "
            "UI to get a performance benefit.",
            render_size.width, render_size.height);
    } else {
        SwapChainProxy* proxy = nullptr;
        if (SUCCEEDED(SwapChainProxy::Create(real, device, queue, render_size, output_size,
                                             &proxy))) {
            BFSR_INFO("FSR engaged: game renders %ux%u, presenting %ux%u", render_size.width,
                      render_size.height, output_size.width, output_size.height);
            result = proxy;
        }
    }

    device->Release();
    queue->Release();
    return result;
}

HRESULT STDMETHODCALLTYPE CreateSwapChainForHwndHook(
    IDXGIFactory2* factory, IUnknown* device, HWND hwnd, const DXGI_SWAP_CHAIN_DESC1* desc,
    const DXGI_SWAP_CHAIN_FULLSCREEN_DESC* fullscreen_desc, IDXGIOutput* restrict_to_output,
    IDXGISwapChain1** swapchain) {
    ModInstance::Instance().EnsureInitialised();

    if (desc == nullptr || swapchain == nullptr) {
        return g_create_swapchain_for_hwnd(factory, device, hwnd, desc, fullscreen_desc,
                                           restrict_to_output, swapchain);
    }

    fsr::Extent render_size{desc->Width, desc->Height};
    if (!render_size.valid()) {
        // A zero size means "use the window's client area"; resolve it so the
        // ratio arithmetic has real numbers to work with.
        RECT client{};
        if (hwnd != nullptr && ::GetClientRect(hwnd, &client)) {
            render_size.width = static_cast<uint32_t>(client.right - client.left);
            render_size.height = static_cast<uint32_t>(client.bottom - client.top);
        }
    }
    const fsr::Extent output_size = DecideOutputSize(hwnd, render_size);

    // The real swapchain is created at the output resolution; the game will
    // never see it.
    DXGI_SWAP_CHAIN_DESC1 real_desc = *desc;
    const bool will_wrap = render_size.valid() && output_size.width > render_size.width;
    if (will_wrap) {
        real_desc.Width = output_size.width;
        real_desc.Height = output_size.height;
        // FSR writes its result with a compute shader, so the destination has
        // to allow unordered access.
        real_desc.BufferUsage |= DXGI_USAGE_UNORDERED_ACCESS;
    }

    const HRESULT created = g_create_swapchain_for_hwnd(
        factory, device, hwnd, will_wrap ? &real_desc : desc, fullscreen_desc, restrict_to_output,
        swapchain);
    if (FAILED(created) || *swapchain == nullptr || !will_wrap) return created;

    if (IDXGISwapChain1* proxy =
            MaybeWrap(*swapchain, device, render_size, output_size)) {
        // The proxy holds its own reference to the real swapchain.
        (*swapchain)->Release();
        *swapchain = proxy;
    }
    return created;
}

HRESULT STDMETHODCALLTYPE CreateSwapChainHook(IDXGIFactory* factory, IUnknown* device,
                                              DXGI_SWAP_CHAIN_DESC* desc,
                                              IDXGISwapChain** swapchain) {
    ModInstance::Instance().EnsureInitialised();
    // The legacy entry point is not used by D3D12 titles; forward it so
    // anything that does call it behaves exactly as it would without us.
    return g_create_swapchain(factory, device, desc, swapchain);
}

}  // namespace

void InstallFactoryHooks(IDXGIFactory* factory) {
    if (factory == nullptr || g_hooks_installed) return;

    IDXGIFactory2* factory2 = nullptr;
    if (SUCCEEDED(factory->QueryInterface(__uuidof(IDXGIFactory2),
                                          reinterpret_cast<void**>(&factory2)))) {
        void* original = HookVtableSlot(factory2, kFactory2CreateSwapChainForHwnd,
                                        reinterpret_cast<void*>(&CreateSwapChainForHwndHook));
        if (original != nullptr) {
            g_create_swapchain_for_hwnd = reinterpret_cast<PfnCreateSwapChainForHwnd>(original);
            g_hooks_installed = true;
        }
        factory2->Release();
    }

    void* original_legacy =
        HookVtableSlot(factory, kFactoryCreateSwapChain,
                       reinterpret_cast<void*>(&CreateSwapChainHook));
    if (original_legacy != nullptr) {
        g_create_swapchain = reinterpret_cast<PfnCreateSwapChain>(original_legacy);
    }

    BFSR_INFO("DXGI swapchain interception %s",
              g_hooks_installed ? "installed" : "NOT installed - running as a pass-through");
}

HRESULT WrapFactoryIfPossible(HRESULT creation_result, REFIID riid, void** factory) {
    (void)riid;
    if (FAILED(creation_result) || factory == nullptr || *factory == nullptr) {
        return creation_result;
    }
    ModInstance::Instance().EnsureInitialised();

    IDXGIFactory* as_factory = nullptr;
    if (SUCCEEDED(static_cast<IUnknown*>(*factory)->QueryInterface(
            __uuidof(IDXGIFactory), reinterpret_cast<void**>(&as_factory)))) {
        InstallFactoryHooks(as_factory);
        as_factory->Release();
    }
    return creation_result;
}

}  // namespace bfsr::renderer
