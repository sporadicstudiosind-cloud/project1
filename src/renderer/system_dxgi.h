// beamng-fsr — access to the real system DXGI.
//
// The mod ships as `dxgi.dll` next to BeamNG's executable. Windows resolves
// DXGI from the application directory before System32, so the game loads us;
// we load the genuine library from the system directory and forward
// everything. Nothing is injected into another process and nothing about the
// game's files is modified: deleting our dxgi.dll uninstalls the mod.
#pragma once

#include <windows.h>

#include <dxgi1_6.h>

namespace bfsr::renderer {

/// Lazily loads %SystemRoot%\System32\dxgi.dll and resolves the documented
/// entry points. Thread-safe; the first caller wins.
class SystemDxgi {
public:
    static SystemDxgi& Instance();

    bool Available();

    HRESULT CreateFactory(REFIID riid, void** factory);
    HRESULT CreateFactory1(REFIID riid, void** factory);
    HRESULT CreateFactory2(UINT flags, REFIID riid, void** factory);
    HRESULT GetDebugInterface1(UINT flags, REFIID riid, void** debug);
    HRESULT DeclareAdapterRemovalSupport();

    /// Resolves any other export by name, for the undocumented entry points
    /// the operating system's own components use.
    FARPROC Resolve(const char* name);

private:
    void EnsureLoaded();

    HMODULE module_ = nullptr;
    bool attempted_ = false;
    CRITICAL_SECTION lock_{};
    bool lock_ready_ = false;

    decltype(&::CreateDXGIFactory) create_factory_ = nullptr;
    decltype(&::CreateDXGIFactory1) create_factory1_ = nullptr;
    decltype(&::CreateDXGIFactory2) create_factory2_ = nullptr;
    HRESULT(WINAPI* get_debug_interface1_)(UINT, REFIID, void**) = nullptr;
    HRESULT(WINAPI* declare_adapter_removal_support_)() = nullptr;
};

}  // namespace bfsr::renderer
