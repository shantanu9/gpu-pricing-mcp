# Handoff: GPU Pricing MCP Server — Phase 1 (Standalone Build + Deploy + Test)

## Objective

Build a **real MCP server** using the official MCP TypeScript SDK that exposes
GPU pricing and availability as callable tools. Deploy it to Render (free tier)
as a hosted HTTP service that anyone on the internet can use. Test it via Claude
Code session. Do NOT touch the existing Agentic Advisor pipeline in this phase.

---

## What "real MCP server" means — read this first

This is not a TypeScript module to be imported. It is a **separate standalone
project** that runs as an HTTP service using the StreamableHTTP MCP transport.
Clients connect to it over the internet via a URL — not via a local process or
a TypeScript import.

Key distinctions from what was built previously:

- Separate GitHub repo: `gpu-pricing-mcp` — completely independent of agentic-advisor
- HTTP transport (`StreamableHTTPServerTransport`) not stdio
- Deployed to Render as a persistent web service with a public URL
- Tools declared via MCP schema — clients discover them dynamically at runtime
- Any MCP-compatible client anywhere on the internet can connect and call the tools
- Agentic Advisor pipeline will connect to it in Phase 2 as an HTTP client
- Claude Code connects to it in Phase 1 for testing via its remote MCP config

---

## Project setup — brand new repo

Create a new directory `gpu-pricing-mcp` completely separate from agentic-advisor.
Initialize it as its own project:

```bash
mkdir gpu-pricing-mcp
cd gpu-pricing-mcp
git init
npm init -y
```

This project has no dependency on Next.js, React, Supabase, Groq, or anything
from agentic-advisor. Clean slate.

---

## Install dependencies

```bash
npm install @modelcontextprotocol/sdk zod express
npm install -D typescript tsx @types/node @types/express
```

- `@modelcontextprotocol/sdk` — official MCP SDK, provides server + transport
- `zod` — input schema validation for tool parameters
- `express` — HTTP server that the MCP transport runs on
- `tsx` — run TypeScript directly without compiling (dev + Render)

---

## `package.json`

```json
{
  "name": "gpu-pricing-mcp",
  "version": "1.0.0",
  "type": "module",
  "scripts": {
    "start": "tsx src/index.ts",
    "dev": "tsx --watch src/index.ts",
    "build": "tsc"
  },
  "engines": {
    "node": ">=20"
  },
  "dependencies": {
    "@modelcontextprotocol/sdk": "latest",
    "express": "^4.18.0",
    "zod": "latest"
  },
  "devDependencies": {
    "@types/express": "^4.17.0",
    "@types/node": "^20",
    "tsx": "latest",
    "typescript": "^5"
  }
}
```

---

## `tsconfig.json`

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "outDir": "./dist",
    "rootDir": "./src",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true
  },
  "include": ["src/**/*"],
  "exclude": ["node_modules", "dist"]
}
```

---

## Folder structure

```
gpu-pricing-mcp/
  src/
    index.ts                      ← entry point, starts Express + MCP transport
    server.ts                     ← MCP server definition, tool registration
    tools/
      get-gpu-pricing.ts          ← fetches live GPU rates, returns structured pricing
      get-gpu-availability.ts     ← returns regional GPU availability status
    providers/
      azure.ts                    ← Azure Retail API fetch + parse
      coreweave.ts                ← CoreWeave pricing (fallback rates)
      lambda.ts                   ← Lambda Labs public API fetch + parse
    fallback.ts                   ← hardcoded reference rates when APIs fail
    cache.ts                      ← TTL in-memory cache
    auth.ts                       ← API key validation middleware
    health.ts                     ← health check endpoint for keepalive
  .env.example
  .gitignore
  package.json
  tsconfig.json
  README.md
```

---

## Entry point — `src/index.ts`

This is the key difference from the previous implementation. Instead of stdio,
this uses StreamableHTTPServerTransport over Express HTTP.

```typescript
import express from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createGpuPricingServer } from "./server.js";
import { apiKeyAuth } from "./auth.js";
import { healthRouter } from "./health.js";

const app = express();
app.use(express.json());

// Health check — no auth required, used for keepalive pings
app.use("/health", healthRouter);

// MCP endpoint — requires API key
app.post("/mcp", apiKeyAuth, async (req, res) => {
  try {
    const server = createGpuPricingServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error("[mcp] request error:", err);
    if (!res.headersSent) {
      res.status(500).json({ error: "Internal server error" });
    }
  }
});

const PORT = process.env.PORT ?? 3000;
app.listen(PORT, () => {
  console.log(`[gpu-pricing-mcp] listening on port ${PORT}`);
  console.log(`[gpu-pricing-mcp] MCP endpoint: POST /mcp`);
  console.log(`[gpu-pricing-mcp] Health check: GET /health`);
});
```

Note: `console.log` is fine here — stdout is not reserved for MCP protocol
messages when using HTTP transport (only stdio transport reserves stdout).

---

## Health check — `src/health.ts`

This endpoint is called every 10 minutes by UptimeRobot to keep the Render
free tier service warm. Without this the service spins down after 15 minutes
of inactivity and the next real request takes 30-60 seconds to respond.

```typescript
import { Router } from "express";

export const healthRouter = Router();

healthRouter.get("/", (_req, res) => {
  res.json({
    status: "ok",
    service: "gpu-pricing-mcp",
    version: "1.0.0",
    timestamp: new Date().toISOString(),
  });
});
```

---

## Auth middleware — `src/auth.ts`

Simple API key validation. Callers must pass their key in the Authorization
header as a Bearer token.

```typescript
import { Request, Response, NextFunction } from "express";

// In production these would be stored in a database.
// For Phase 1, a single key loaded from environment variable is sufficient.
export function apiKeyAuth(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) {
    res.status(401).json({ error: "Missing Authorization header" });
    return;
  }

  const key = authHeader.slice(7);
  const validKeys = (process.env.API_KEYS ?? "").split(",").map((k) => k.trim()).filter(Boolean);

  if (!validKeys.includes(key)) {
    res.status(403).json({ error: "Invalid API key" });
    return;
  }

  next();
}
```

---

## Server definition — `src/server.ts`

```typescript
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { handleGetGpuPricing } from "./tools/get-gpu-pricing.js";
import { handleGetGpuAvailability } from "./tools/get-gpu-availability.js";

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
      gpu_type: z.enum(["H100 SXM", "H100 PCIe", "A100 SXM", "A100 PCIe", "L40S"])
        .describe("GPU model to price"),
      region: z.string()
        .describe("Cloud region e.g. eastus, us-west-2, us-central1"),
      nodes_required: z.number().int().min(1)
        .describe("Number of 8-GPU nodes needed"),
    },
    async ({ gpu_type, region, nodes_required }) => {
      const result = await handleGetGpuPricing(gpu_type, region, nodes_required);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.tool(
    "get_gpu_availability",
    "Check whether a GPU SKU is currently available in a given cloud region. " +
    "Returns availability status per provider with notes on quota and wait times.",
    {
      gpu_type: z.enum(["H100 SXM", "H100 PCIe", "A100 SXM", "A100 PCIe", "L40S"])
        .describe("GPU model to check"),
      region: z.string()
        .describe("Cloud region to check availability in"),
      provider: z.enum(["azure", "coreweave", "lambda", "all"]).default("all")
        .describe("Which provider to check"),
    },
    async ({ gpu_type, region, provider }) => {
      const result = await handleGetGpuAvailability(gpu_type, region, provider);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  return server;
}
```

---

## TTL Cache — `src/cache.ts`

```typescript
const TTL_MS = 60 * 60 * 1000; // 1 hour

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export class TtlCache<T> {
  private store = new Map<string, CacheEntry<T>>();

  get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key: string, value: T, ttlMs = TTL_MS): void {
    this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
  }
}
```

Note: This is an in-memory cache. It resets on every deploy or restart.
For Phase 1 this is acceptable. Phase 2 upgrade path is Redis/Upstash.

---

## Fallback rates — `src/fallback.ts`

Verified reference rates used when live APIs are unavailable.

```typescript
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
  },
  coreweave: {
    "H100 SXM": { sku: "H100_SXM5_80GB_x8",   payg_per_hour: 76.00 },
    "A100 SXM": { sku: "A100_SXM4_80GB_x8",   payg_per_hour: 38.40 },
    "L40S":     { sku: "L40S_x8",              payg_per_hour: 22.40 },
  },
  lambda: {
    "H100 SXM": { sku: "gpu_8x_h100_sxm5",        payg_per_hour: 63.92 },
    "A100 SXM": { sku: "gpu_8x_a100_80gb_sxm4",   payg_per_hour: 30.00 },
  },
} as const;
```

---

## Tool implementations

### `src/tools/get-gpu-pricing.ts`

```typescript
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
  providers: { azure?: ProviderRates; coreweave?: ProviderRates; lambda?: ProviderRates };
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
    .sort(([, a], [, b]) =>
      (a?.per_node_per_year?.reserved_1yr ?? Infinity) -
      (b?.per_node_per_year?.reserved_1yr ?? Infinity)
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
```

### `src/tools/get-gpu-availability.ts`

```typescript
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
};

export async function handleGetGpuAvailability(
  gpuType: string,
  region: string,
  provider: "azure" | "coreweave" | "lambda" | "all",
): Promise<GpuAvailabilityResult> {
  const result: GpuAvailabilityResult = {
    gpu_type: gpuType, region, providers: {},
    checked_at: new Date().toISOString(),
  };

  if (provider === "azure" || provider === "all") {
    const constraints = AZURE_AVAILABILITY[gpuType];
    const note = constraints?.[region] ?? constraints?.["default"] ?? "Unknown";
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
    result.providers.lambda = {
      available: ["H100 SXM", "A100 SXM"].includes(gpuType),
      note: ["H100 SXM", "A100 SXM"].includes(gpuType)
        ? "Available — check cloud.lambdalabs.com for real-time capacity"
        : "Limited availability for this GPU type",
    };
  }

  return result;
}
```

---

## Provider implementations

### `src/providers/azure.ts`

Use Node.js `https` module — NOT `fetch`. Using native https avoids any
runtime patching issues and keeps this server dependency-free.

```typescript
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
  gpuType: string, region: string, nodesRequired: number,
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

    const paygHourly = item.retailPrice;
    const fb = FALLBACK_RATES.azure[gpuType as keyof typeof FALLBACK_RATES.azure];
    const ratio1yr = fb ? fb.reserved_1yr_per_hour / fb.payg_per_hour : 0.64;
    const ratio3yr = fb ? fb.reserved_3yr_per_hour / fb.payg_per_hour : 0.45;

    const rates = buildRates("azure", sku, paygHourly, paygHourly * ratio1yr, paygHourly * ratio3yr, nodesRequired, "live");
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
  return buildRates("azure", GPU_SKU_MAP[gpuType] ?? gpuType,
    f.payg_per_hour, f.reserved_1yr_per_hour, f.reserved_3yr_per_hour, nodesRequired, "fallback");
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
  nodes: number, source: "live" | "fallback"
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
```

### `src/providers/coreweave.ts`

CoreWeave has no public pricing API. Uses fallback rates directly.

```typescript
import { FALLBACK_RATES } from "../fallback.js";
import { ProviderRates } from "../tools/get-gpu-pricing.js";

export async function fetchCoreWeaveGpuPricing(
  gpuType: string, _region: string, nodesRequired: number,
): Promise<ProviderRates | null> {
  const f = FALLBACK_RATES.coreweave[gpuType as keyof typeof FALLBACK_RATES.coreweave];
  if (!f) return null;
  const H = 8760;
  const p = f.payg_per_hour;
  return {
    provider: "coreweave", sku: f.sku,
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
    currency: "USD", source: "fallback",
  };
}
```

### `src/providers/lambda.ts`

Lambda Labs has a public pricing API — no auth required.

```typescript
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
  gpuType: string, nodesRequired: number,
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

    const p = instance.instance_type.price_cents_per_hour / 100;
    const H = 8760;
    const rates: ProviderRates = {
      provider: "lambda", sku: instanceType,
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
      currency: "USD", source: "live",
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
    provider: "lambda", sku: f.sku,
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
    currency: "USD", source: "fallback",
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
```

---

## Environment variables — `.env.example`

```
# Comma-separated list of valid API keys
# Generate with: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
API_KEYS=your-api-key-here,another-key-here

# Port (Render sets this automatically)
PORT=3000
```

Add `.env` to `.gitignore`. Never commit real keys.

---

## Deploy to Render

**Step 1 — Push to GitHub**

```bash
git add .
git commit -m "initial: gpu-pricing-mcp server"
git remote add origin https://github.com/YOUR_USERNAME/gpu-pricing-mcp.git
git push -u origin main
```

**Step 2 — Create Render web service**

- Go to render.com → New → Web Service
- Connect your GitHub repo `gpu-pricing-mcp`
- Settings:
  - Environment: Node
  - Build command: `npm install`
  - Start command: `npm start`
  - Plan: Free

**Step 3 — Add environment variables in Render dashboard**

Under Environment → Add Environment Variable:

```
API_KEYS = <generate a secure random key>
```

Generate a key with:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Save it somewhere safe — you will need it for Claude Code config and later
for the Agentic Advisor pipeline.

**Step 4 — Deploy**

Click Deploy. Render will build and start the service. You will get a public
URL like `https://gpu-pricing-mcp.onrender.com`.

**Step 5 — Verify deployment**

```bash
curl https://gpu-pricing-mcp.onrender.com/health
```

Should return:
```json
{ "status": "ok", "service": "gpu-pricing-mcp", "version": "1.0.0", "timestamp": "..." }
```

Test the MCP endpoint directly:
```bash
curl -X POST https://gpu-pricing-mcp.onrender.com/mcp \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

Should return a list of your two tools.

---

## Set up UptimeRobot keepalive (do this after deployment)

Render's free tier spins down after 15 minutes of inactivity. Without a
keepalive the first request after idle takes 30-60 seconds — unacceptable
for an MCP server being called mid-pipeline in Phase 2.

UptimeRobot pings your health endpoint every 5 minutes, keeping the service
warm at all times. This is done by you manually after deployment — Claude Code
does not need to do this.

1. Go to uptimerobot.com → Sign up free
2. Add New Monitor:
   - Monitor Type: HTTP(s)
   - Friendly Name: gpu-pricing-mcp
   - URL: `https://gpu-pricing-mcp.onrender.com/health`
   - Monitoring Interval: 5 minutes
3. Save

That's it. Your free tier service now behaves like a paid always-warm instance.

**Note on Render terms of service:** Render's free tier is intended to spin
down on inactivity. Keepalive pings are a widely used workaround. Upgrade to
the $7/month paid tier before Phase 2 pipeline integration to ensure
production-grade reliability and eliminate this concern entirely.

---

## Register with Claude Code for testing

Once deployed, add the remote server to Claude Code's MCP config.
On macOS: `~/.claude/claude_desktop_config.json`
On Windows: `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "gpu-pricing": {
      "type": "http",
      "url": "https://gpu-pricing-mcp.onrender.com/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_API_KEY"
      }
    }
  }
}
```

Restart Claude Code after saving.

---

## How to verify everything is working

**Step 1 — Health check (no auth)**
```bash
curl https://gpu-pricing-mcp.onrender.com/health
```
Expect: `{ "status": "ok" }`

**Step 2 — Tool discovery**
```bash
curl -X POST https://gpu-pricing-mcp.onrender.com/mcp \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```
Expect: JSON listing `get_gpu_pricing` and `get_gpu_availability` with their schemas.

**Step 3 — Direct tool call**
```bash
curl -X POST https://gpu-pricing-mcp.onrender.com/mcp \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -d '{
    "jsonrpc": "2.0",
    "id": 2,
    "method": "tools/call",
    "params": {
      "name": "get_gpu_pricing",
      "arguments": {
        "gpu_type": "H100 SXM",
        "region": "eastus",
        "nodes_required": 2
      }
    }
  }'
```
Expect: Structured pricing JSON with Azure, CoreWeave, and Lambda rates.

**Step 4 — Claude Code session**

Open Claude Code. It should show `gpu-pricing` as a connected MCP server.
Ask:
```
What is the current pricing for 2 H100 SXM nodes in eastus across all providers?
```
You will see the `get_gpu_pricing` tool call appear in Claude Code's tool
use panel in real time. This is MCP working as designed.

Ask:
```
Is the H100 SXM available in eastus and westus2 right now?
```
You will see `get_gpu_availability` called live.

**Step 5 — Verify auth is enforced**
```bash
curl -X POST https://gpu-pricing-mcp.onrender.com/mcp \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```
Expect: `401 Unauthorized` — no bearer token, request rejected.

**Step 6 — Verify fallback**

In Render dashboard, temporarily set `API_KEYS` to an invalid value and
redeploy. Make a tool call with your real key — should get 403. Fix the key,
redeploy, then temporarily set a bad URL inside `azure.ts` to verify the
Azure fallback path returns data with `source: "fallback"` rather than
erroring. Revert and redeploy after verifying.

---

## What NOT to do in this phase

- Do not touch agentic-advisor repo at all
- Do not add an MCP client to the pipeline — that is Phase 2
- Do not use stdio transport — this server is HTTP only
- Do not use `fetch` — use Node.js `https` module throughout
- Do not store API keys in code or commit `.env` to git
- Do not add real-time CoreWeave API fetching — they have no public API,
  fallback rates are correct for Phase 1

---

## Definition of done for Phase 1

- [ ] Separate `gpu-pricing-mcp` repo exists on GitHub
- [ ] `GET /health` returns `{ status: "ok" }` from the live Render URL
- [ ] `POST /mcp` without auth returns 401
- [ ] `POST /mcp tools/list` with valid API key returns both tools with schemas
- [ ] `get_gpu_pricing` returns structured JSON with Azure, CoreWeave,
      and Lambda rates and a `data_freshness` field
- [ ] `get_gpu_availability` returns regional availability per provider
- [ ] Azure live fetch works for H100 SXM eastus — `data_freshness: "live"`
- [ ] Lambda live fetch works — `source: "live"` in lambda provider rates
- [ ] Breaking a provider fetch causes graceful fallback, not a 500 error
- [ ] Claude Code session shows `gpu-pricing` as connected MCP server
- [ ] Claude Code can call both tools live and receive structured responses
- [ ] UptimeRobot monitor is set up and showing green
- [ ] agentic-advisor repo has zero changes

---

## Phase 2 preview (do not implement now)

Once Phase 1 is verified:

1. Upgrade Render to $7/month paid tier — eliminates cold starts permanently
2. Add `src/mcp/client.ts` to agentic-advisor — MCP HTTP client that calls
   the hosted server with the API key from environment variable
3. Update `sizing-engine.ts` to call `get_gpu_pricing` after computing
   `nodes_required`
4. Update TCO stage to use live multi-cloud rates instead of hardcoded
   `azure-pricing.ts` values
5. Replace Redis/Upstash for shared persistent cache across deploys

Phase 2 handoff will be written after Phase 1 is confirmed working end to end.
