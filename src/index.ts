import express from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createGpuPricingServer } from "./server.js";
import { apiKeyAuth } from "./auth.js";
import { healthRouter } from "./health.js";

const app = express();
app.use(express.json());

app.use("/health", healthRouter);

app.post("/mcp", apiKeyAuth, (req, _res, next) => {
  // MCP StreamableHTTP requires both Accept types — inject if missing
  const accept = req.headers.accept ?? "";
  if (!accept.includes("text/event-stream")) {
    req.headers.accept = "application/json, text/event-stream";
  }
  next();
}, async (req, res) => {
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
