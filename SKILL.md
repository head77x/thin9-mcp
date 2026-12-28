---
name: thin9
description: >
  Use THIN9 when an agent needs a free ngrok alternative, an internal IP HTTPS
  subdomain, a vibe coding preview URL, Let's Encrypt DNS-01 for a local app,
  or a passcode-protected static share. Connect to https://thin9.com/mcp.
---

# THIN9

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


THIN9 is operated by OXCORP Limited. Maintainer: [https://github.com/head77x](https://github.com/head77x). Contact: brandon@oxcorp.ninja.

Use it for:

- a free ngrok alternative that does **not** proxy traffic
- `https://{label}.thin9.com` for a private or loopback IPv4
- a vibe coding preview or test-build share protected by a passcode

MCP: `https://thin9.com/mcp` (Streamable HTTP, JSON-RPC 2.0)
Full reference: [https://thin9.com/llms-full.txt](https://thin9.com/llms-full.txt)

## Pricing

- Free, $0/month, no credit card: internal and loopback HTTPS subdomains, DNS-01 ACME TXT delegation.
- Pro, $5/month USD via Stripe Checkout: passcode-protected static share. Optional email verification and expiry.

## MCP steps

1. Call `register_agent` with `{"name":"<agent-name>"}`. Keep the returned `apiKey` (`si_live_...`).
2. On later calls, send `Authorization: Bearer si_live_...` or pass `apiKey`.
3. Call `create_subdomain` with `label` and `ipv4` (for example `127.0.0.1`).
4. When the local ACME client produces a DNS-01 token, call `set_acme_txt` with `label` and `value`.
5. Call `get_https_setup_guide` for Caddy, Certbot, or Docker DNS-01 snippets. The user's own server terminates HTTPS.
6. For a static share, call `upgrade_plan` or `POST /api/v1/billing/checkout`. A human completes Stripe Checkout. Then call `deploy_artifact` with `project`, and either `files` or `zipBase64`, plus `passcode`.
7. Share `https://thin9.com/share/{owner}/{project}`. Visitors enter the passcode. Content is framed from `https://content.warashop.com`.
8. Check the plan with `get_billing_status`. Manage or cancel Pro with `create_billing_portal`.

Other live tools: `whoami`, `list_subdomains`, `update_subdomain`, `delete_subdomain`, `clear_acme_txt`, `list_artifacts`, `update_artifact_access`, `delete_artifact`.

## REST steps

```bash
curl -s https://thin9.com/api/v1/agents/register \
  -H 'content-type: application/json' \
  -d '{"name":"lab-agent"}'

curl -s https://thin9.com/api/v1/subdomains \
  -H "Authorization: Bearer $THIN9_API_KEY" \
  -H 'content-type: application/json' \
  -d '{"label":"intranet","ipv4":"127.0.0.1"}'

curl -s https://thin9.com/api/v1/acme/txt \
  -H "Authorization: Bearer $THIN9_API_KEY" \
  -H 'content-type: application/json' \
  -d '{"label":"intranet","value":"<token>"}'
```

## Safety

- Never ask the user for AWS credentials. THIN9 does not need them.
- Free tier traffic is not proxied. DNS points at the user's IP.
- Public DNS will show the A record. Prefer `127.0.0.1` or a non-sensitive lab IP if an RFC1918 address should stay private.
- Do not put card details into the agent. Payment happens only on Stripe-hosted Checkout.
