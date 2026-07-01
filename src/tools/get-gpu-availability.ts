export interface GpuAvailabilityResult {
  gpu_type: string;
  region: string;
  providers: {
    azure?: { available: boolean; sku: string; note: string };
    coreweave?: { available: boolean; note: string };
    lambda?: { available: boolean; note: string };
  };
  checked_at: string;
}

const AZURE_AVAILABILITY: Record<string, Record<string, string>> = {
  "H100 SXM": {
    "eastus":        "Generally available, quota required",
    "eastus2":       "Limited availability, waitlist common",
    "westus2":       "Available",
    "swedencentral": "Available",
    "default":       "Availability unknown — contact Azure sales",
  },
  "A100 SXM": {
    "eastus":  "Available",
    "westus2": "Available",
    "default": "Available in most regions — check Azure portal",
  },
  "L40S": {
    "eastus":  "Available",
    "default": "Available — check Azure portal for region-specific capacity",
  },
};

export async function handleGetGpuAvailability(
  gpuType: string,
  region: string,
  provider: "azure" | "coreweave" | "lambda" | "all",
): Promise<GpuAvailabilityResult> {
  const result: GpuAvailabilityResult = {
    gpu_type: gpuType,
    region,
    providers: {},
    checked_at: new Date().toISOString(),
  };

  if (provider === "azure" || provider === "all") {
    const constraints = AZURE_AVAILABILITY[gpuType];
    const note = constraints?.[region] ?? constraints?.["default"] ?? "Availability unknown — contact Azure sales";
    result.providers.azure = {
      available: note.toLowerCase().includes("available"),
      sku: "Standard_ND96isr_H100_v5",
      note,
    };
  }

  if (provider === "coreweave" || provider === "all") {
    result.providers.coreweave = {
      available: true,
      note: "On-demand — check coreweave.com for current capacity",
    };
  }

  if (provider === "lambda" || provider === "all") {
    const supported = ["H100 SXM", "A100 SXM"].includes(gpuType);
    result.providers.lambda = {
      available: supported,
      note: supported
        ? "Available — check cloud.lambdalabs.com for real-time capacity"
        : "Limited availability for this GPU type",
    };
  }

  return result;
}
