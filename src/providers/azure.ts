import https from "https";
import { TtlCache } from "../cache.js";
import { FALLBACK_RATES } from "../fallback.js";
import { ProviderRates } from "../tools/get-gpu-pricing.js";

const cache = new TtlCache<ProviderRates>();

const GPU_SKU_MAP: Record<string, string> = {
  "H100 SXM":  "Standard_ND96isr_H100_v5",
  "H100 PCIe": "Standard_NC40ads_H100_v5",
  "A100 SXM":  "Standard_ND96asr_v4",
  "A100 PCIe": "Standard_NC24ads_A100_v4",
  "L40S":      "Standard_NC40ads_L40S_v3",
};

function httpsGet(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 5000 }, (res) => {
      let data = "";
      res.on("data", (chunk) => { data += chunk; });
      res.on("end", () => resolve(data));
    });
    req.on("error", reject);
    req.on("timeout", () => { req.destroy(); reject(new Error("timeout")); });
  });
}

export async function fetchAzureGpuPricing(
  gpuType: string,
  region: string,
  nodesRequired: number,
): Promise<ProviderRates | null> {
  const sku = GPU_SKU_MAP[gpuType];
  if (!sku) return null;

  const cacheKey = `azure:${gpuType}:${region}`;
  const cached = cache.get(cacheKey);
  if (cached) return { ...cached, ...scaleTotals(cached, nodesRequired) };

  try {
    const filter = encodeURIComponent(
      `armSkuName eq '${sku}' and armRegionName eq '${region}' and priceType eq 'Consumption'`
    );
    const raw = await httpsGet(`https://prices.azure.com/api/retail/prices?$filter=${filter}`);
    const data = JSON.parse(raw);
    const item = data?.Items?.[0];

    if (!item?.retailPrice) return buildFallback(gpuType, nodesRequired);

    const paygHourly = item.retailPrice as number;
    const fb = FALLBACK_RATES.azure[gpuType as keyof typeof FALLBACK_RATES.azure];
    const ratio1yr = fb ? fb.reserved_1yr_per_hour / fb.payg_per_hour : 0.64;
    const ratio3yr = fb ? fb.reserved_3yr_per_hour / fb.payg_per_hour : 0.45;

    const rates = buildRates(
      "azure", sku, paygHourly,
      paygHourly * ratio1yr, paygHourly * ratio3yr,
      nodesRequired, "live",
    );
    cache.set(cacheKey, rates);
    return rates;
  } catch (err) {
    console.error("[azure] fetch failed:", err);
    return buildFallback(gpuType, nodesRequired);
  }
}

function buildFallback(gpuType: string, nodesRequired: number): ProviderRates | null {
  const f = FALLBACK_RATES.azure[gpuType as keyof typeof FALLBACK_RATES.azure];
  if (!f) return null;
  return buildRates(
    "azure", GPU_SKU_MAP[gpuType] ?? gpuType,
    f.payg_per_hour, f.reserved_1yr_per_hour, f.reserved_3yr_per_hour,
    nodesRequired, "fallback",
  );
}

function scaleTotals(rates: ProviderRates, nodes: number): Pick<ProviderRates, "total_cost"> {
  const H = 8760;
  return {
    total_cost: {
      year1_payg:         Math.round(rates.per_node_per_hour.payg         * H * nodes),
      year1_reserved_1yr: Math.round(rates.per_node_per_hour.reserved_1yr * H * nodes),
      year3_reserved_3yr: Math.round(rates.per_node_per_hour.reserved_3yr * H * 3 * nodes),
    },
  };
}

function buildRates(
  provider: string, sku: string,
  payg: number, res1yr: number, res3yr: number,
  nodes: number, source: "live" | "fallback",
): ProviderRates {
  const H = 8760;
  return {
    provider, sku,
    per_node_per_hour: { payg, reserved_1yr: res1yr, reserved_3yr: res3yr },
    per_node_per_year: {
      payg:         Math.round(payg   * H),
      reserved_1yr: Math.round(res1yr * H),
      reserved_3yr: Math.round(res3yr * H),
    },
    total_cost: {
      year1_payg:         Math.round(payg   * H * nodes),
      year1_reserved_1yr: Math.round(res1yr * H * nodes),
      year3_reserved_3yr: Math.round(res3yr * H * 3 * nodes),
    },
    currency: "USD", source,
  };
}
