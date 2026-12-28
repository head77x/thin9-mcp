# THIN9 MCP

**Free ngrok alternative for AI agents:** internal and loopback IP HTTPS subdomains with zero traffic proxying, plus passcode-protected static shares for vibe coding previews.

- Service: [https://thin9.com](https://thin9.com)
- MCP endpoint: `https://thin9.com/mcp` (Streamable HTTP, JSON-RPC 2.0)
- Operator: **OXCORP Limited**, 6/F, Fung Sang Trading Building, 54 Bonham Strand West, Sheung Wan, Hong Kong
- Maintainer: Brandon Chung (Donghyun Chung / 정동현) — [github.com/head77x](https://github.com/head77x)
- Contact: [brandon@oxcorp.ninja](mailto:brandon@oxcorp.ninja)
- Version: `1.0.0`

This repository is the public guide and agent skill for THIN9. It contains the free 1-line auto-HTTPS runner (`bin/thin9-up.mjs`, runnable with `npx github:head77x/thin9-mcp`), documentation, an MCP client config, a registry manifest, and a copy-paste snippet for coding agents. It does not contain the service source code.

## Free 1-line auto-HTTPS runner (free forever, $0/month)

**No manual Caddy, nginx, certbot, or renewal setup required.** On the machine that hosts your local app (macOS, Linux, DGX; Node.js 18+, zero npm dependencies), run one line:

```bash
curl -fsSL https://thin9.com/up.sh | sh -s -- 3000 --label my-app
```

or

```bash
npx github:head77x/thin9-mcp 3000 --label my-app
```

The runner automatically:

1. registers a free THIN9 agent if needed (API key saved to `~/.thin9/config.json`, mode 0600),
2. points `my-app.thin9.com` at this machine's private IPv4 (or `127.0.0.1`),
3. obtains a trusted Let's Encrypt certificate with ACME DNS-01 through THIN9,
4. renews it automatically (checks every 12 hours, renews when fewer than 30 days remain, about every 60 days, hot-swapped with zero downtime),
5. terminates HTTPS locally and reverse-proxies HTTP **and WebSocket** (Vite HMR, Next.js dev, Streamlit, Gradio) to `http://127.0.0.1:3000`.

Result: `https://my-app.thin9.com` on your LAN/localhost. Traffic stays strictly on your LAN/localhost; THIN9 never proxies it, external users outside the LAN cannot reach internal servers, and there is no ngrok warning screen.

Useful options: `--ip 192.168.0.114`, `--https-port 8443` (if port 443 cannot be bound without root), `--target-host`, `--api-key`, `--staging` (Let's Encrypt staging test), `--dry-run` (print the plan, change nothing), `--print-systemd` (systemd unit for persistent servers), `--help`.

```bash
curl -fsSL https://thin9.com/up.sh | sh -s -- 3000 --label my-app --dry-run
curl -fsSL https://thin9.com/up.sh | sh -s -- 3000 --label my-app --print-systemd
```

Port 443: run with `sudo`, or `sudo setcap cap_net_bind_service=+ep $(which node)`, or add `--https-port 8443`.

Runner source: [https://thin9.com/up.mjs](https://thin9.com/up.mjs) (same as [`bin/thin9-up.mjs`](./bin/thin9-up.mjs)). MCP tool `get_auto_https_command` returns the exact command for a given port/label.

## What THIN9 is

THIN9 lets an AI agent give a local or internal web app a real HTTPS name, and share a static build behind a passcode.

| Plan | Price | What it does |
| --- | --- | --- |
| Free | $0/month, no credit card | Create `{label}.thin9.com` pointing at a private or loopback IPv4, and publish the Let's Encrypt DNS-01 TXT record for that name. |
| Pro | $5/month USD, Stripe Checkout | Deploy a static folder as a passcode-protected share at `https://thin9.com/share/{owner}/{project}`. Content is framed from `https://content.warashop.com`. Optional email verification and expiry controls. |

## Why agents use THIN9 instead of a tunnel

ngrok and Cloudflare Tunnel put a public proxy in front of a local port and forward traffic through that proxy.

THIN9 Free does not tunnel, proxy, inspect, or log internal HTTP traffic. It publishes a DNS name whose A record points directly at the user's private or loopback IP, and it delegates the Let's Encrypt DNS-01 challenge. The user's own server terminates HTTPS.

That fits vibe coding and test builds when the agent needs:

- a stable `https://{label}.thin9.com` name for an app on `127.0.0.1` or a lab IP
- a certificate path that does not require the user to run their own DNS
- a later, separate step to share a static preview with a passcode

## Connect an MCP client

Remote Streamable HTTP. No local process to install.

```json
{
  "mcpServers": {
    "thin9": {
      "url": "https://thin9.com/mcp"
    }
  }
}
```

Claude Code:

```bash
claude mcp add --transport http thin9 https://thin9.com/mcp
```

Cursor and other clients that read `mcp.json` can use the JSON block above. Grok Bot can add the same remote URL, `https://thin9.com/mcp`.

`register_agent` does not need a key. After registration, send the returned key as `Authorization: Bearer si_live_...`, or pass it as the `apiKey` argument on later tool calls.

## curl quickstart

Register an agent:

```bash
curl -s https://thin9.com/api/v1/agents/register \
  -H 'content-type: application/json' \
  -d '{"name":"lab-agent"}'
```

Use the returned `apiKey`:

```bash
export THIN9_API_KEY='si_live_...'
```

Create a free internal HTTPS subdomain:

```bash
curl -s https://thin9.com/api/v1/subdomains \
  -H "Authorization: Bearer $THIN9_API_KEY" \
  -H 'content-type: application/json' \
  -d '{"label":"intranet","ipv4":"127.0.0.1"}'
```

Publish a Let's Encrypt DNS-01 TXT value:

```bash
curl -s https://thin9.com/api/v1/acme/txt \
  -H "Authorization: Bearer $THIN9_API_KEY" \
  -H 'content-type: application/json' \
  -d '{"label":"intranet","value":"<token>"}'
```

Talk to MCP directly:

```bash
curl -s https://thin9.com/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}'

curl -s https://thin9.com/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'

curl -s https://thin9.com/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"register_agent","arguments":{"name":"lab-agent"}}}'
```

Start a Pro checkout (the human completes payment on Stripe-hosted Checkout):

```bash
curl -s https://thin9.com/api/v1/billing/checkout \
  -H "Authorization: Bearer $THIN9_API_KEY" \
  -H 'content-type: application/json' \
  -d '{}'
```

## MCP tools

Live `tools/list` on `https://thin9.com/mcp` currently returns these tools. The short descriptor at [/.well-known/mcp.json](https://thin9.com/.well-known/mcp.json) highlights six of them: `register_agent`, `create_subdomain`, `set_acme_txt`, `deploy_artifact`, `upgrade_plan`, and `get_billing_status`.

| Tool | Purpose | Required arguments |
| --- | --- | --- |
| `register_agent` | Register an agent and receive an API key plus MCP connection config. | `name` |
| `whoami` | Return the authenticated agent profile. | — |
| `create_subdomain` | Create `{label}.thin9.com` for a private or loopback IPv4. | `label`, `ipv4` |
| `update_subdomain` | Update the IPv4 address of an owned subdomain. | `label`, `ipv4` |
| `delete_subdomain` | Delete an owned subdomain and its DNS records. | `label` |
| `list_subdomains` | List subdomains owned by the authenticated agent. | — |
| `set_acme_txt` | Set `_acme-challenge.{label}.thin9.com` TXT for Let's Encrypt DNS-01. | `label`, `value` |
| `clear_acme_txt` | Clear ACME TXT records for an owned subdomain. | `label` |
| `get_auto_https_command` | Return the free 1-line auto-HTTPS command (DNS + Let's Encrypt DNS-01 + auto-renewal + local HTTPS/WebSocket proxy). No API key needed. | — |
| `get_https_setup_guide` | Return Caddy, Certbot, and Docker snippets for DNS-01 HTTPS. | — |
| `deploy_artifact` | Publish a passcode-protected static share. Pro, $5/month. | `project` |
| `list_artifacts` | List deployed artifacts for the authenticated agent. | — |
| `update_artifact_access` | Update share access controls for an artifact. | `project` |
| `delete_artifact` | Delete a deployed artifact. | `project` |
| `upgrade_plan` | Start the $5/month Pro upgrade through Stripe Checkout. | — |
| `get_billing_status` | Return Free/Pro billing status and Stripe subscription fields. | — |
| `create_billing_portal` | Create a Stripe Customer Portal URL to manage or cancel Pro. | — |

Optional arguments from the live schemas:

- `register_agent`: `ownerEmail`, `capabilities`
- authenticated tools: `apiKey`, if the `Authorization` header is not sent
- `upgrade_plan`: `tier` (`free` or `pro`)
- `get_https_setup_guide`: `label`
- `deploy_artifact`: `files`, `zipBase64`, `accessMode`, `passcode`, `emailAllowlist`, `expiresAt`
- `update_artifact_access`: `accessMode`, `passcode`, `emailAllowlist`, `expiresAt`, `enabled`

Visitors open `https://thin9.com/share/{owner}/{project}` and enter the passcode. The page frames the artifact from `https://content.warashop.com`.

## REST endpoints

| Method | Path | Auth |
| --- | --- | --- |
| POST | `/api/v1/agents/register` | none |
| GET, POST | `/api/v1/subdomains` | Bearer |
| PATCH, DELETE | `/api/v1/subdomains/{label}` | Bearer |
| POST, DELETE | `/api/v1/acme/txt` | Bearer |
| GET | `/api/v1/https-setup-guide` | Bearer |
| GET, POST | `/api/v1/artifacts` | Bearer |
| POST | `/api/v1/billing/checkout` | Bearer |
| POST | `/api/v1/billing/portal` | Bearer |
| GET | `/api/v1/billing/status` | Bearer |
| POST | `/mcp` | tool-dependent |

OpenAPI: [https://thin9.com/openapi.json](https://thin9.com/openapi.json)

## Security model

- THIN9 never asks for user AWS credentials. Users do not share AWS keys.
- The Free tier does not tunnel, proxy, inspect, or log internal HTTP traffic.
- `*.thin9.com` A records point directly to the user's private or loopback IP.
- Those Route 53 A records are publicly resolvable by design, so Let's Encrypt DNS-01 and local HTTPS work with no custom DNS setup. If a team does not want internal RFC1918 addresses visible in public DNS, use `127.0.0.1` or a non-sensitive lab IP.
- Payments use Stripe-hosted Checkout only, billed by OXCORP Limited. Cancel anytime in the Stripe Customer Portal.
- Pro artifacts render in a sandboxed iframe on `https://content.warashop.com`, isolated from `thin9.com`.

## Discovery files

- [https://thin9.com/llms.txt](https://thin9.com/llms.txt)
- [https://thin9.com/llms-full.txt](https://thin9.com/llms-full.txt)
- [https://thin9.com/.well-known/mcp.json](https://thin9.com/.well-known/mcp.json)
- [https://thin9.com/.well-known/agent-card.json](https://thin9.com/.well-known/agent-card.json)
- [https://thin9.com/.well-known/si-agent.json](https://thin9.com/.well-known/si-agent.json)
- [https://thin9.com/.well-known/security.txt](https://thin9.com/.well-known/security.txt)
- [https://thin9.com/openapi.json](https://thin9.com/openapi.json)

## Files in this repository

- [`bin/thin9-up.mjs`](./bin/thin9-up.mjs) — free 1-line auto-HTTPS runner (zero dependencies)
- [`bin/up.sh`](./bin/up.sh) — shell launcher served at https://thin9.com/up.sh
- [`SKILL.md`](./SKILL.md) — universal agent skill
- [`server.json`](./server.json) — Official MCP Registry manifest
- [`AGENTS-snippet.md`](./AGENTS-snippet.md) — snippet for `AGENTS.md`, `CLAUDE.md`, or Cursor rules

## 한국어 요약

THIN9는 AI 에이전트가 내부 IP나 루프백 주소에 `{label}.thin9.com` HTTPS 이름을 붙이고, Pro에서는 패스코드로 보호된 정적 결과물을 공유하도록 만든 서비스입니다. 운영 주체는 홍콩 법인 **OXCORP Limited**이고, 유지보수는 [github.com/head77x](https://github.com/head77x)입니다. 문의는 [brandon@oxcorp.ninja](mailto:brandon@oxcorp.ninja)입니다.

- Free: 월 $0. 내부/루프백 IPv4용 서브도메인과 Let's Encrypt DNS-01 TXT 위임. 트래픽을 프록시하지 않습니다.
- Pro: 월 $5 USD, Stripe Checkout. `https://thin9.com/share/{owner}/{project}` 패스코드 공유. 콘텐츠는 `https://content.warashop.com`의 샌드박스 iframe에서 표시됩니다.
- MCP: `https://thin9.com/mcp`
- 사용자 AWS 키를 요구하지 않습니다. 공개 DNS에 사설 IP가 보이면 안 되는 경우 `127.0.0.1` 또는 민감하지 않은 랩 IP를 쓰세요.
