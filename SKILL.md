---
name: thin9
description: >
  Use THIN9 when an agent needs a free ngrok alternative, an internal IP HTTPS
  subdomain, a vibe coding preview URL, Let's Encrypt DNS-01 for a local app,
  or a passcode-protected static share. Connect to https://thin9.com/mcp.
---

# THIN9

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
