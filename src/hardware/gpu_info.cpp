#include "hardware/gpu_info.h"

namespace bfsr::hw {

const char* ToString(Vendor vendor) noexcept {
    switch (vendor) {
        case Vendor::kAmd: return "AMD";
        case Vendor::kNvidia: return "NVIDIA";
        case Vendor::kIntel: return "Intel";
        case Vendor::kMicrosoft: return "Microsoft";
        case Vendor::kUnknown: return "unknown";
    }
    return "unknown";
}

Vendor VendorFromPciId(uint32_t vendor_id) {
    switch (vendor_id) {
        case kVendorIdAmd: return Vendor::kAmd;
        case kVendorIdNvidia: return Vendor::kNvidia;
        case kVendorIdIntel: return Vendor::kIntel;
        case kVendorIdMicrosoft: return Vendor::kMicrosoft;
        default: return Vendor::kUnknown;
    }
}

}  // namespace bfsr::hw
