import express from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createGpuPricingServer } from "./server.js";
import { apiKeyAuth } from "./auth.js";
import { healthRouter } from "./health.js";

const app = express();
app.use(express.json());

app.use("/health", healthRouter);

// Session store — maps session ID to active transport
const sessions = new Map<string, StreamableHTTPServerTransport>();

app.post("/mcp", apiKeyAuth, async (req, res) => {
  try {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;

    // Reuse existing session transport if available
    if (sessionId && sessions.has(sessionId)) {
      const transport = sessions.get(sessionId)!;
      await transport.handleRequest(req, res, req.body);
      return;
    }

    // New session — only valid for initialize requests
    const isInit = req.body?.method === "initialize";
    if (sessionId && !isInit) {
      res.status(400).json({ error: "Session not found" });
      return;
    }

    const server = createGpuPricingServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      onsessioninitialized: (id) => {
        sessions.set(id, transport);
        // Clean up session after 30 minutes of no activity
        setTimeout(() => sessions.delete(id), 30 * 60 * 1000);
      },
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
