// beamng-fsr — the exports of the replacement dxgi.dll.
//
// Two kinds of entry point live here.
//
//  * The documented factory functions, which we implement: they call the real
//    DXGI and then wrap the returned factory so we can see swapchain creation.
//
//  * The undocumented ones (DXGID3D10*, CompatString, ...). Direct3D 11 and
//    the D3D10 layer call these internally, so a replacement dxgi.dll must
//    still provide them or anything that creates a D3D11 device in the process
//    - BeamNG's Chromium-based UI compositor, an overlay - fails to start.
//    Their signatures are not published, so they are forwarded with a generic
//    eight-argument thunk. On the x64 calling convention the first four
//    integer/pointer arguments travel in registers and the rest in stack
//    slots the caller already allocated, so forwarding more arguments than the
//    callee reads is harmless; every one of these functions takes pointers and
//    integers only.
#include <windows.h>

#include <dxgi1_6.h>

#include "core/log.h"
#include "renderer/dxgi_proxy.h"
#include "renderer/system_dxgi.h"

using bfsr::renderer::SystemDxgi;

namespace {

using GenericProc = HRESULT(WINAPI*)(void*, void*, void*, void*, void*, void*, void*, void*);

/// Resolves `name` from the system DXGI once and calls it.
HRESULT ForwardGeneric(const char* name, void* a0, void* a1, void* a2, void* a3, void* a4,
                       void* a5, void* a6, void* a7) {
    const auto target = reinterpret_cast<GenericProc>(SystemDxgi::Instance().Resolve(name));
    if (target == nullptr) {
        BFSR_WARN("system dxgi.dll does not export '%s'", name);
        return E_NOTIMPL;
    }
    return target(a0, a1, a2, a3, a4, a5, a6, a7);
}

#define BFSR_FORWARD_UNDOCUMENTED(symbol)                                                     \
    extern "C" __declspec(dllexport) HRESULT WINAPI symbol(void* a0, void* a1, void* a2,      \
                                                           void* a3, void* a4, void* a5,      \
                                                           void* a6, void* a7) {              \
        return ForwardGeneric(#symbol, a0, a1, a2, a3, a4, a5, a6, a7);                       \
    }

}  // namespace

extern "C" __declspec(dllexport) HRESULT WINAPI CreateDXGIFactory(REFIID riid, void** factory) {
    const HRESULT result = SystemDxgi::Instance().CreateFactory(riid, factory);
    return bfsr::renderer::WrapFactoryIfPossible(result, riid, factory);
}

extern "C" __declspec(dllexport) HRESULT WINAPI CreateDXGIFactory1(REFIID riid, void** factory) {
    const HRESULT result = SystemDxgi::Instance().CreateFactory1(riid, factory);
    return bfsr::renderer::WrapFactoryIfPossible(result, riid, factory);
}

extern "C" __declspec(dllexport) HRESULT WINAPI CreateDXGIFactory2(UINT flags, REFIID riid,
                                                                   void** factory) {
    const HRESULT result = SystemDxgi::Instance().CreateFactory2(flags, riid, factory);
    return bfsr::renderer::WrapFactoryIfPossible(result, riid, factory);
}

extern "C" __declspec(dllexport) HRESULT WINAPI DXGIGetDebugInterface1(UINT flags, REFIID riid,
                                                                       void** debug) {
    return SystemDxgi::Instance().GetDebugInterface1(flags, riid, debug);
}

extern "C" __declspec(dllexport) HRESULT WINAPI DXGIDeclareAdapterRemovalSupport() {
    return SystemDxgi::Instance().DeclareAdapterRemovalSupport();
}

BFSR_FORWARD_UNDOCUMENTED(DXGID3D10CreateDevice)
BFSR_FORWARD_UNDOCUMENTED(DXGID3D10CreateLayeredDevice)
BFSR_FORWARD_UNDOCUMENTED(DXGID3D10GetLayeredDeviceSize)
BFSR_FORWARD_UNDOCUMENTED(DXGID3D10RegisterLayers)
BFSR_FORWARD_UNDOCUMENTED(DXGIReportAdapterConfiguration)
BFSR_FORWARD_UNDOCUMENTED(CompatString)
BFSR_FORWARD_UNDOCUMENTED(CompatValue)
BFSR_FORWARD_UNDOCUMENTED(SetAppCompatStringPointer)
