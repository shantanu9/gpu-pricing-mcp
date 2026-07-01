import { FALLBACK_RATES } from "../fallback.js";
import { ProviderRates } from "../tools/get-gpu-pricing.js";

export async function fetchCoreWeaveGpuPricing(
  gpuType: string,
  _region: string,
  nodesRequired: number,
): Promise<ProviderRates | null> {
  const f = FALLBACK_RATES.coreweave[gpuType as keyof typeof FALLBACK_RATES.coreweave];
  if (!f) return null;
  const H = 8760;
  const p = f.payg_per_hour;
  return {
    provider: "coreweave",
    sku: f.sku,
    per_node_per_hour: { payg: p, reserved_1yr: p * 0.70, reserved_3yr: p * 0.55 },
    per_node_per_year: {
      payg:         Math.round(p        * H),
      reserved_1yr: Math.round(p * 0.70 * H),
      reserved_3yr: Math.round(p * 0.55 * H),
    },
    total_cost: {
      year1_payg:         Math.round(p        * H * nodesRequired),
      year1_reserved_1yr: Math.round(p * 0.70 * H * nodesRequired),
      year3_reserved_3yr: Math.round(p * 0.55 * H * 3 * nodesRequired),
    },
    currency: "USD",
    source: "fallback",
  };
}
