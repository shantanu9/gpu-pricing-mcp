import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { handleGetGpuPricing } from "./tools/get-gpu-pricing.js";
import { handleGetGpuAvailability } from "./tools/get-gpu-availability.js";

const GPU_TYPES = ["H100 SXM", "H100 PCIe", "A100 SXM", "A100 PCIe", "L40S"] as const;

export function createGpuPricingServer(): McpServer {
  const server = new McpServer({
    name: "gpu-pricing",
    version: "1.0.0",
  });

  server.tool(
    "get_gpu_pricing",
    "Fetch current GPU compute pricing from Azure, CoreWeave, and Lambda Labs " +
    "for a given GPU type and region. Returns PAYG, 1yr reserved, and 3yr " +
    "reserved rates per node per hour and per year. Falls back to verified " +
    "reference rates if live APIs are unavailable.",
    {
      gpu_type: z.enum(GPU_TYPES).describe("GPU model to price"),
      region: z.string().describe("Cloud region e.g. eastus, us-west-2, us-central1"),
      nodes_required: z.number().int().min(1).describe("Number of 8-GPU nodes needed"),
    },
    async ({ gpu_type, region, nodes_required }) => {
      const result = await handleGetGpuPricing(gpu_type, region, nodes_required);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  server.tool(
    "get_gpu_availability",
    "Check whether a GPU SKU is currently available in a given cloud region. " +
    "Returns availability status per provider with notes on quota and wait times.",
    {
      gpu_type: z.enum(GPU_TYPES).describe("GPU model to check"),
      region: z.string().describe("Cloud region to check availability in"),
      provider: z
        .enum(["azure", "coreweave", "lambda", "all"])
        .default("all")
        .describe("Which provider to check"),
    },
    async ({ gpu_type, region, provider }) => {
      const result = await handleGetGpuAvailability(gpu_type, region, provider);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  return server;
}
