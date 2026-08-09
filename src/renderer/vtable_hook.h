// beamng-fsr — minimal COM vtable interception.
//
// Replacing one function pointer in a COM object's vtable is the smallest
// intervention that lets a module observe an API it is not a party to. It is
// process-local, touches no game code or files, installs no inline patches,
// and is undone by writing the original pointer back.
//
// Slot indices are fixed by the interface definitions and are ABI-stable; each
// use site lists the method order it counted.
#pragma once

#include <windows.h>

#include <cstdint>

namespace bfsr::renderer {

/// Swaps vtable entry `slot` of the COM object at `instance` for `hook`.
/// Returns the previous pointer, or nullptr on failure.
inline void* HookVtableSlot(void* instance, size_t slot, void* hook) {
    if (instance == nullptr || hook == nullptr) return nullptr;
    void** vtable = *reinterpret_cast<void***>(instance);
    if (vtable == nullptr) return nullptr;

    DWORD previous_protection = 0;
    if (!::VirtualProtect(&vtable[slot], sizeof(void*), PAGE_READWRITE, &previous_protection)) {
        return nullptr;
    }
    void* original = vtable[slot];
    if (original == hook) {
        ::VirtualProtect(&vtable[slot], sizeof(void*), previous_protection, &previous_protection);
        return nullptr;  // already installed
    }
    vtable[slot] = hook;
    ::VirtualProtect(&vtable[slot], sizeof(void*), previous_protection, &previous_protection);
    ::FlushInstructionCache(::GetCurrentProcess(), nullptr, 0);
    return original;
}

}  // namespace bfsr::renderer
