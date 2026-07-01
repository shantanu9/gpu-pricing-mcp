import { fetchAzureGpuPricing } from "../providers/azure.js";
import { fetchCoreWeaveGpuPricing } from "../providers/coreweave.js";
import { fetchLambdaGpuPricing } from "../providers/lambda.js";

export interface ProviderRates {
  provider: string;
  sku: string;
  per_node_per_hour: { payg: number; reserved_1yr: number; reserved_3yr: number };
  per_node_per_year: { payg: number; reserved_1yr: number; reserved_3yr: number };
  total_cost: { year1_payg: number; year1_reserved_1yr: number; year3_reserved_3yr: number };
  currency: "USD";
  source: "live" | "fallback";
}

export interface GpuPricingResult {
  gpu_type: string;
  region: string;
  nodes_required: number;
  providers: {
    azure?: ProviderRates;
    coreweave?: ProviderRates;
    lambda?: ProviderRates;
  };
  recommended_provider: string;
  data_freshness: "live" | "fallback";
  fetched_at: string;
}

export async function handleGetGpuPricing(
  gpuType: string,
  region: string,
  nodesRequired: number,
): Promise<GpuPricingResult> {
  const [azure, coreweave, lambda] = await Promise.allSettled([
    fetchAzureGpuPricing(gpuType, region, nodesRequired),
    fetchCoreWeaveGpuPricing(gpuType, region, nodesRequired),
    fetchLambdaGpuPricing(gpuType, nodesRequired),
  ]);

  const providers: GpuPricingResult["providers"] = {};
  let anyLive = false;

  if (azure.status === "fulfilled" && azure.value) {
    providers.azure = azure.value;
    if (azure.value.source === "live") anyLive = true;
  }
  if (coreweave.status === "fulfilled" && coreweave.value) {
    providers.coreweave = coreweave.value;
    if (coreweave.value.source === "live") anyLive = true;
  }
  if (lambda.status === "fulfilled" && lambda.value) {
    providers.lambda = lambda.value;
    if (lambda.value.source === "live") anyLive = true;
  }

  const byYear1 = Object.entries(providers)
    .filter(([, r]) => r?.per_node_per_year?.reserved_1yr)
    .sort(
      ([, a], [, b]) =>
        (a?.per_node_per_year?.reserved_1yr ?? Infinity) -
        (b?.per_node_per_year?.reserved_1yr ?? Infinity),
    );

  return {
    gpu_type: gpuType,
    region,
    nodes_required: nodesRequired,
    providers,
    recommended_provider: byYear1[0]?.[0] ?? "azure",
    data_freshness: anyLive ? "live" : "fallback",
    fetched_at: new Date().toISOString(),
  };
}
