#include "renderer/system_dxgi.h"

#include <string>

#include "core/log.h"

namespace bfsr::renderer {

SystemDxgi& SystemDxgi::Instance() {
    static SystemDxgi instance;
    if (!instance.lock_ready_) {
        // Racing initialisers would both InitializeCriticalSection; the static
        // local above is already thread-safe under C++11 semantics, so this
        // only runs once.
        ::InitializeCriticalSection(&instance.lock_);
        instance.lock_ready_ = true;
    }
    return instance;
}

void SystemDxgi::EnsureLoaded() {
    ::EnterCriticalSection(&lock_);
    if (!attempted_) {
        attempted_ = true;
        char system_directory[MAX_PATH] = {};
        const UINT length = ::GetSystemDirectoryA(system_directory, MAX_PATH);
        if (length > 0) {
            const std::string path = std::string(system_directory, length) + "\\dxgi.dll";
            module_ = ::LoadLibraryA(path.c_str());
            if (module_ == nullptr) {
                BFSR_ERROR("could not load the system DXGI from '%s' (error %lu)", path.c_str(),
                           ::GetLastError());
            }
        }
        if (module_ != nullptr) {
            create_factory_ = reinterpret_cast<decltype(create_factory_)>(
                ::GetProcAddress(module_, "CreateDXGIFactory"));
            create_factory1_ = reinterpret_cast<decltype(create_factory1_)>(
                ::GetProcAddress(module_, "CreateDXGIFactory1"));
            create_factory2_ = reinterpret_cast<decltype(create_factory2_)>(
                ::GetProcAddress(module_, "CreateDXGIFactory2"));
            get_debug_interface1_ = reinterpret_cast<decltype(get_debug_interface1_)>(
                ::GetProcAddress(module_, "DXGIGetDebugInterface1"));
            declare_adapter_removal_support_ =
                reinterpret_cast<decltype(declare_adapter_removal_support_)>(
                    ::GetProcAddress(module_, "DXGIDeclareAdapterRemovalSupport"));
        }
    }
    ::LeaveCriticalSection(&lock_);
}

bool SystemDxgi::Available() {
    EnsureLoaded();
    return module_ != nullptr;
}

FARPROC SystemDxgi::Resolve(const char* name) {
    EnsureLoaded();
    return module_ != nullptr ? ::GetProcAddress(module_, name) : nullptr;
}

HRESULT SystemDxgi::CreateFactory(REFIID riid, void** factory) {
    EnsureLoaded();
    if (create_factory_ == nullptr) return DXGI_ERROR_UNSUPPORTED;
    return create_factory_(riid, factory);
}

HRESULT SystemDxgi::CreateFactory1(REFIID riid, void** factory) {
    EnsureLoaded();
    if (create_factory1_ == nullptr) return DXGI_ERROR_UNSUPPORTED;
    return create_factory1_(riid, factory);
}

HRESULT SystemDxgi::CreateFactory2(UINT flags, REFIID riid, void** factory) {
    EnsureLoaded();
    if (create_factory2_ == nullptr) return DXGI_ERROR_UNSUPPORTED;
    return create_factory2_(flags, riid, factory);
}

HRESULT SystemDxgi::GetDebugInterface1(UINT flags, REFIID riid, void** debug) {
    EnsureLoaded();
    if (get_debug_interface1_ == nullptr) return DXGI_ERROR_UNSUPPORTED;
    return get_debug_interface1_(flags, riid, debug);
}

HRESULT SystemDxgi::DeclareAdapterRemovalSupport() {
    EnsureLoaded();
    if (declare_adapter_removal_support_ == nullptr) return DXGI_ERROR_UNSUPPORTED;
    return declare_adapter_removal_support_();
}

}  // namespace bfsr::renderer
