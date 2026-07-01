# GPU Pricing MCP — Decision & Implementation Log

## D-001 · Real MCP server, not a TypeScript module

**Decision:** Build a standalone HTTP MCP server using `@modelcontextprotocol/sdk`, not a TypeScript module imported by another project.

**Context:** The previous "MCP" in agentic-advisor (`src/mcp/model-selector-server.ts`) was a plain async function — not a real MCP server. It had no protocol layer, no tool schema, and could not be called by any MCP client.

**Why:** A real MCP server exposes tools over the MCP protocol so any client (Claude Code, agentic-advisor, third-party tools) can discover and call them dynamically at runtime — without code changes on the client side.

---

## D-002 · StreamableHTTP transport over stdio

**Decision:** Use `StreamableHTTPServerTransport` (HTTP) not `StdioServerTransport`.

**Why:** stdio transport is for local processes only — the parent process spawns the child and communicates over stdin/stdout. HTTP transport runs as a persistent web service with a public URL, making it callable from anywhere on the internet. Phase 2 requires agentic-advisor (Vercel) to call the server — stdio is impossible across network boundaries.

---

## D-003 · Separate GitHub repo — `gpu-pricing-mcp`

**Decision:** Completely separate repo from `agentic-advisor`.

**Why:** Different deployment target (Render vs Vercel), different runtime (Node.js server vs Next.js serverless), different dependency tree. Mixing them would couple deployment cycles and create confusion about what runs where.

---

## D-004 · Express + tsx — no build step

**Decision:** Use Express as the HTTP server, `tsx` to run TypeScript directly without compiling.

**Why:** `tsx` eliminates a build step on Render — `npm start` runs `tsx src/index.ts` directly. Faster deploy, simpler config. The tradeoff is slightly slower cold starts (TypeScript transpiled at runtime) which is acceptable for a free-tier server.

---

## D-005 · Session store for stateful MCP flow

**Decision:** Store `StreamableHTTPServerTransport` instances in a `Map<sessionId, transport>` and reuse them across requests.

**Context:** Initial implementation created a new server + transport per HTTP request. This failed because MCP requires a stateful handshake: `initialize` → (subsequent calls with session ID). Without session persistence, every call after `initialize` returned `"Server not initialized"`.

**Fix:** On `initialize`, register the transport in the session store keyed by `mcp-session-id`. On subsequent requests, look up and reuse the existing transport. Sessions expire after 30 minutes.

---

## D-006 · Accept header injection

**Decision:** Check and inject `Accept: application/json, text/event-stream` if the client doesn't send it.

**Context:** The MCP SDK's StreamableHTTP transport requires both MIME types in the Accept header. Direct `curl` calls and some clients omit this, causing a `"Not Acceptable"` error.

**Why:** Makes the server more tolerant of imperfect clients without breaking compliant ones.

---

## D-007 · Node.js `https` module over `fetch`

**Decision:** Use Node.js `https.get()` for all provider API calls, not `fetch`.

**Why:** Avoids runtime patching issues. `fetch` in Node.js can be intercepted or patched by frameworks (Next.js patches it for SSR). Since this server has no framework, `fetch` would work — but `https` is explicit, dependency-free, and consistent with the agentic-advisor pattern that solved the same problem.

---

## D-008 · TTL cache (1hr in-memory)

**Decision:** Cache provider API responses for 1 hour in a `TtlCache<ProviderRates>` stored in process memory.

**Why:** GPU pricing doesn't change minute-to-minute. Caching avoids hammering Azure/Lambda APIs on every tool call and keeps latency low. Tradeoff: cache resets on every Render deploy or restart. Acceptable for Phase 1 — Phase 2 upgrade path is Redis/Upstash for persistent cross-deploy cache.

---

## D-009 · Fallback rates for all providers

**Decision:** Every provider has hardcoded reference rates in `fallback.ts` used when the live API fails.

**Why:** The tool must always return useful data. Azure API can be slow or unavailable; Lambda's public API has no SLA; CoreWeave has no public pricing API at all. Fallback rates are sourced from enterprise quotes and marked `source: "fallback"` so callers know the data is not live.

**CoreWeave:** No public pricing API exists — always uses fallback rates.

---

## D-010 · API key auth via Bearer token

**Decision:** Single `API_KEYS` environment variable (comma-separated) validated against `Authorization: Bearer` header.

**Why:** Simple, standard, sufficient for Phase 1. The key is stored in Render's environment variables (never in code). Multiple keys supported so agentic-advisor and Claude Code can have separate keys and either can be rotated independently.

---

## D-011 · Health endpoint for UptimeRobot keepalive

**Decision:** `GET /health` returns `{"status":"ok"}` with no auth required.

**Why:** Render free tier spins down after 15 minutes of inactivity. UptimeRobot pings `/health` every 5 minutes keeping the service warm. Without this, the first real request after idle takes 30-60 seconds — unacceptable for a pipeline that calls this mid-run.

---

## D-012 · Render free tier + UptimeRobot (not paid)

**Decision:** Deploy to Render free tier for Phase 1, add UptimeRobot keepalive instead of upgrading to paid.

**Why:** Phase 1 is validation — spending $7/month before the tool is proven in production is premature. UptimeRobot (free) effectively eliminates cold start problems. Upgrade to Render paid tier before Phase 2 pipeline integration.

---

## D-013 · Recommended provider by lowest 1yr reserved cost

**Decision:** `recommended_provider` is the provider with the lowest `per_node_per_year.reserved_1yr` cost.

**Why:** 1yr reserved is the most common enterprise commitment for production GPU workloads — not PAYG (too expensive at scale) and not 3yr (too long for most planning horizons). Lambda Labs consistently wins on this metric for H100 SXM ($403K/yr vs Azure $552K/yr for 2 nodes).

---

## Implementation Timeline

| Date | Commit | What |
|------|--------|------|
| 2026-07-01 | `fb13edc` | Initial server — all files, providers, tools, auth, health |
| 2026-07-01 | `fef3c41` | Fix Accept header injection for non-compliant clients |
| 2026-07-01 | `d103fae` | Fix session persistence — store transport by session ID |
| 2026-07-01 | — | Render deployment live at gpu-pricing-mcp.onrender.com |
| 2026-07-01 | — | UptimeRobot keepalive configured (5min interval) |
| 2026-07-01 | — | Claude Code MCP config registered in ~/.claude.json |
| 2026-07-02 | — | Verified end-to-end: initialize → tools/list → get_gpu_pricing |

## Phase 1 Status: COMPLETE ✓

- [x] Server live on Render
- [x] `GET /health` → `{"status":"ok"}`
- [x] `POST /mcp` without auth → 401
- [x] `tools/list` returns both tools with full schemas
- [x] `get_gpu_pricing` returns Azure live + CoreWeave/Lambda fallback rates
- [x] `data_freshness: "live"` confirmed for Azure H100 SXM eastus
- [x] UptimeRobot keepalive active
- [x] Claude Code MCP registered and connected

## Phase 2 Preview

1. Upgrade Render to $7/month paid tier
2. Add `src/mcp/client.ts` to agentic-advisor — HTTP client calling this server
3. Update `sizing-engine.ts` to call `get_gpu_pricing` after computing `nodes_required`
4. Replace hardcoded `azure-pricing.ts` TCO values with live multi-cloud rates
5. Add Redis/Upstash for persistent cache across deploys
