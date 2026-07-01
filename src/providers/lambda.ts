import https from "https";
import { TtlCache } from "../cache.js";
import { FALLBACK_RATES } from "../fallback.js";
import { ProviderRates } from "../tools/get-gpu-pricing.js";

const cache = new TtlCache<ProviderRates>();

const GPU_INSTANCE_MAP: Record<string, string> = {
  "H100 SXM": "gpu_8x_h100_sxm5",
  "A100 SXM": "gpu_8x_a100_80gb_sxm4",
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

export async function fetchLambdaGpuPricing(
  gpuType: string,
  nodesRequired: number,
): Promise<ProviderRates | null> {
  const instanceType = GPU_INSTANCE_MAP[gpuType];
  if (!instanceType) return null;

  const cacheKey = `lambda:${gpuType}`;
  const cached = cache.get(cacheKey);
  if (cached) return scaleTotals(cached, nodesRequired);

  try {
    const raw = await httpsGet("https://cloud.lambdalabs.com/api/v1/instance-types");
    const data = JSON.parse(raw);
    const instance = data?.data?.[instanceType];
    if (!instance?.instance_type?.price_cents_per_hour) return buildFallback(gpuType, nodesRequired);

    const p = (instance.instance_type.price_cents_per_hour as number) / 100;
    const H = 8760;
    const rates: ProviderRates = {
      provider: "lambda",
      sku: instanceType,
      per_node_per_hour: { payg: p, reserved_1yr: p * 0.72, reserved_3yr: p * 0.58 },
      per_node_per_year: {
        payg:         Math.round(p        * H),
        reserved_1yr: Math.round(p * 0.72 * H),
        reserved_3yr: Math.round(p * 0.58 * H),
      },
      total_cost: {
        year1_payg:         Math.round(p        * H * nodesRequired),
        year1_reserved_1yr: Math.round(p * 0.72 * H * nodesRequired),
        year3_reserved_3yr: Math.round(p * 0.58 * H * 3 * nodesRequired),
      },
      currency: "USD",
      source: "live",
    };
    cache.set(cacheKey, rates);
    return rates;
  } catch (err) {
    console.error("[lambda] fetch failed:", err);
    return buildFallback(gpuType, nodesRequired);
  }
}

function buildFallback(gpuType: string, nodesRequired: number): ProviderRates | null {
  const f = FALLBACK_RATES.lambda[gpuType as keyof typeof FALLBACK_RATES.lambda];
  if (!f) return null;
  const H = 8760;
  const p = f.payg_per_hour;
  return {
    provider: "lambda",
    sku: f.sku,
    per_node_per_hour: { payg: p, reserved_1yr: p * 0.72, reserved_3yr: p * 0.58 },
    per_node_per_year: {
      payg:         Math.round(p        * H),
      reserved_1yr: Math.round(p * 0.72 * H),
      reserved_3yr: Math.round(p * 0.58 * H),
    },
    total_cost: {
      year1_payg:         Math.round(p        * H * nodesRequired),
      year1_reserved_1yr: Math.round(p * 0.72 * H * nodesRequired),
      year3_reserved_3yr: Math.round(p * 0.58 * H * 3 * nodesRequired),
    },
    currency: "USD",
    source: "fallback",
  };
}

function scaleTotals(rates: ProviderRates, nodes: number): ProviderRates {
  const H = 8760;
  return {
    ...rates,
    total_cost: {
      year1_payg:         Math.round(rates.per_node_per_hour.payg         * H * nodes),
      year1_reserved_1yr: Math.round(rates.per_node_per_hour.reserved_1yr * H * nodes),
      year3_reserved_3yr: Math.round(rates.per_node_per_hour.reserved_3yr * H * 3 * nodes),
    },
  };
}
