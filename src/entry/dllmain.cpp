// beamng-fsr — module entry point.
//
// DllMain runs under the loader lock, so it does the absolute minimum: record
// our own module handle and disable thread notifications. All real
// initialisation happens lazily on the first DXGI call, by which point the
// process is fully running.
#include <windows.h>

#include "renderer/mod_instance.h"

BOOL WINAPI DllMain(HINSTANCE module, DWORD reason, LPVOID) {
    switch (reason) {
        case DLL_PROCESS_ATTACH:
            ::DisableThreadLibraryCalls(module);
            bfsr::renderer::ModInstance::SetModuleHandle(module);
            break;
        case DLL_PROCESS_DETACH:
            // Only tear down on an explicit FreeLibrary. On process exit the
            // loader has already stopped other threads and touching D3D12
            // objects here is a reliable way to hang or crash on shutdown.
            bfsr::renderer::ModInstance::NotifyProcessDetach();
            break;
        default:
            break;
    }
    return TRUE;
}
