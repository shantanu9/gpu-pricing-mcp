export const FALLBACK_RATES = {
  azure: {
    "H100 SXM": {
      sku: "Standard_ND96isr_H100_v5",
      payg_per_hour:         98.32,
      reserved_1yr_per_hour: 63.01,
      reserved_3yr_per_hour: 43.84,
    },
    "A100 SXM": {
      sku: "Standard_ND96asr_v4",
      payg_per_hour:         32.77,
      reserved_1yr_per_hour: 21.00,
      reserved_3yr_per_hour: 14.60,
    },
    "L40S": {
      sku: "Standard_NC40ads_L40S_v3",
      payg_per_hour:         18.36,
      reserved_1yr_per_hour: 11.75,
      reserved_3yr_per_hour:  8.20,
    },
    "H100 PCIe": {
      sku: "Standard_NC40ads_H100_v5",
      payg_per_hour:         72.00,
      reserved_1yr_per_hour: 46.08,
      reserved_3yr_per_hour: 32.40,
    },
    "A100 PCIe": {
      sku: "Standard_NC24ads_A100_v4",
      payg_per_hour:         18.00,
      reserved_1yr_per_hour: 11.52,
      reserved_3yr_per_hour:  8.10,
    },
  },
  coreweave: {
    "H100 SXM":  { sku: "H100_SXM5_80GB_x8",  payg_per_hour: 76.00 },
    "H100 PCIe": { sku: "H100_PCIe_80GB_x8",   payg_per_hour: 58.00 },
    "A100 SXM":  { sku: "A100_SXM4_80GB_x8",   payg_per_hour: 38.40 },
    "A100 PCIe": { sku: "A100_PCIe_80GB_x8",   payg_per_hour: 28.80 },
    "L40S":      { sku: "L40S_x8",              payg_per_hour: 22.40 },
  },
  lambda: {
    "H100 SXM": { sku: "gpu_8x_h100_sxm5",      payg_per_hour: 63.92 },
    "A100 SXM": { sku: "gpu_8x_a100_80gb_sxm4", payg_per_hour: 30.00 },
  },
} as const;
