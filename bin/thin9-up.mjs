#!/usr/bin/env node
// THIN9 free 1-line auto-HTTPS runner.
//
//   curl -fsSL https://thin9.com/up.sh | sh -s -- 3000 --label my-app
//   npx github:head77x/thin9-mcp 3000 --label my-app
//
// One command does everything needed to serve a local HTTP app at
// https://{label}.thin9.com inside your LAN / on localhost:
//   1. registers a free THIN9 agent (API key saved in ~/.thin9/config.json)
//   2. points {label}.thin9.com at this machine's private IPv4 (or 127.0.0.1)
//   3. obtains a Let's Encrypt certificate with ACME v2 DNS-01 via THIN9
//   4. renews it automatically (checks every 12 h, renews when < 30 days remain)
//   5. terminates HTTPS locally and reverse-proxies HTTP + WebSocket to the app
//
// Zero external dependencies: Node.js 18+ built-ins only.
// Free forever ($0/month). THIN9 never proxies your traffic.

import crypto from "node:crypto";
import tls from "node:tls";
import dns from "node:dns/promises";
import fs, { realpathSync } from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const VERSION = "1.0.0";
const DEFAULT_API = "https://thin9.com";
const LE_PROD = "https://acme-v02.api.letsencrypt.org/directory";
const LE_STAGING = "https://acme-staging-v02.api.letsencrypt.org/directory";
const RENEW_CHECK_MS = 12 * 60 * 60 * 1000;
const RESERVED_LABELS = new Set([
  "www", "api", "mcp", "share", "console", "admin", "mail", "ns1", "ns2", "cdn", "status", "app",
  "ftp", "smtp", "imap", "pop", "blog", "docs", "help", "support", "static", "assets", "content",
  "origin", "thin9", "warashop", "autoconfig", "autodiscover", "localhost", "dashboard", "login",
  "auth", "sso", "vpn", "git", "registry",
]);

const HOME = process.env.THIN9_HOME || path.join(os.homedir(), ".thin9");

function log(...args) {
  console.log("[thin9 " + new Date().toISOString() + "]", ...args);
}
function warn(...args) {
  console.error("[thin9 " + new Date().toISOString() + "]", ...args);
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

export const HELP = "THIN9 auto-HTTPS runner " + VERSION + " (free forever, $0/month)\n" +
"\n" +
"Usage:\n" +
"  curl -fsSL https://thin9.com/up.sh | sh -s -- [port] [options]\n" +
"  npx github:head77x/thin9-mcp [port] [options]\n" +
"  node thin9-up.mjs [port] [options]\n" +
"\n" +
"Serves your local HTTP app at https://{label}.thin9.com with a real Let's Encrypt\n" +
"certificate. Handles DNS, DNS-01 issuance, 60-day auto-renewal and the local\n" +
"HTTPS + WebSocket reverse proxy. No Caddy, nginx, certbot or cron needed.\n" +
"\n" +
"Options:\n" +
"  <port>                 Local app port (default 3000)\n" +
"  --port <port>          Same as <port>\n" +
"  --label <name>         Subdomain label, e.g. dgx-app -> https://dgx-app.thin9.com\n" +
"                         (default: <hostname>-<port>)\n" +
"  --ip <ipv4>            Private/loopback IPv4 for the DNS A record\n" +
"                         (default: first RFC1918 address, else 127.0.0.1)\n" +
"  --https-port <port>    HTTPS listen port (default 443)\n" +
"  --target-host <host>   Upstream host (default 127.0.0.1)\n" +
"  --bind <address>       Listen address (default 0.0.0.0)\n" +
"  --api-key <key>        THIN9 API key (default: ~/.thin9/config.json, else auto-register)\n" +
"  --staging              Use Let's Encrypt staging (untrusted test certificates)\n" +
"  --dry-run              Validate and print the plan; no DNS changes, no sockets\n" +
"  --print-systemd        Print a systemd unit for this configuration and exit\n" +
"  -h, --help             Show this help\n" +
"  -v, --version          Show version\n" +
"\n" +
"Environment:\n" +
"  THIN9_HOME             State directory (default ~/.thin9)\n" +
"  THIN9_API_KEY          API key (same as --api-key)\n" +
"  THIN9_API_BASE         API base URL (default https://thin9.com)\n";

function parsePort(value, name) {
  if (!/^\d+$/.test(String(value))) throw new Error(name + " must be a port number, got '" + value + "'");
  const n = Number(value);
  if (n < 1 || n > 65535) throw new Error(name + " must be between 1 and 65535");
  return n;
}

export function sanitizeLabel(raw) {
  let label = String(raw)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63)
    .replace(/-+$/g, "");
  if (!label) label = "app";
  if (RESERVED_LABELS.has(label)) label = (label + "-app").slice(0, 63);
  return label;
}

export function detectPrivateIpv4() {
  const candidates = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const addr of addrs || []) {
      if (addr.family !== "IPv4" && addr.family !== 4) continue;
      if (addr.internal) continue;
      const [a, b] = addr.address.split(".").map(Number);
      const rfc1918 = a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
      if (!rfc1918) continue;
      // Prefer physical/LAN interfaces over docker/bridge/virtual ones.
      const virtual = /^(docker|br-|veth|virbr|cni|flannel|tailscale|zt|tun|tap|utun|wg)/.test(name);
      candidates.push({ ip: addr.address, virtual });
    }
  }
  candidates.sort((x, y) => Number(x.virtual) - Number(y.virtual));
  return candidates[0]?.ip || "127.0.0.1";
}

function isPrivateOrLoopback(ip) {
  const parts = ip.split(".");
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p) || Number(p) > 255 || (p.length > 1 && p[0] === "0"))) return false;
  const [a, b] = parts.map(Number);
  return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

export function parseArgs(argv) {
  const opts = {
    port: null,
    label: null,
    ip: null,
    httpsPort: 443,
    targetHost: "127.0.0.1",
    bind: "0.0.0.0",
    apiKey: process.env.THIN9_API_KEY || null,
    apiBase: (process.env.THIN9_API_BASE || DEFAULT_API).replace(/\/$/, ""),
    staging: false,
    dryRun: false,
    printSystemd: false,
    help: false,
    version: false,
    // Testing hooks: serve an existing certificate instead of running ACME.
    certFile: null,
    keyFile: null,
    acmeDirectory: null,
  };
  const need = (i, flag) => {
    if (i + 1 >= argv.length) throw new Error(flag + " requires a value");
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
    const flag = eq > 0 ? arg.slice(0, eq) : arg;
    const inline = eq > 0 ? arg.slice(eq + 1) : null;
    const value = () => {
      if (inline !== null) return inline;
      const v = need(i, flag);
      i += 1;
      return v;
    };
    switch (flag) {
      case "--port": opts.port = parsePort(value(), "--port"); break;
      case "--label": opts.label = value(); break;
      case "--ip": opts.ip = value(); break;
      case "--https-port": opts.httpsPort = parsePort(value(), "--https-port"); break;
      case "--target-host": opts.targetHost = value(); break;
      case "--bind": opts.bind = value(); break;
      case "--api-key": opts.apiKey = value(); break;
      case "--api-base": opts.apiBase = value().replace(/\/$/, ""); break;
      case "--staging": opts.staging = true; break;
      case "--dry-run": opts.dryRun = true; break;
      case "--print-systemd": opts.printSystemd = true; break;
      case "--cert": opts.certFile = value(); break;
      case "--key": opts.keyFile = value(); break;
      case "--acme-directory": opts.acmeDirectory = value(); break;
      case "-h": case "--help": opts.help = true; break;
      case "-v": case "--version": opts.version = true; break;
      default:
        if (arg.startsWith("-") && arg !== "-") throw new Error("Unknown option '" + arg + "'. See --help.");
        if (opts.port !== null) throw new Error("Unexpected argument '" + arg + "'");
        opts.port = parsePort(arg, "port");
    }
  }
  if (opts.port === null) opts.port = 3000;
  if (opts.label === null) {
    const host = os.hostname().split(".")[0];
    opts.label = sanitizeLabel(host + "-" + opts.port);
    opts.labelGenerated = true;
  } else {
    const clean = opts.label.trim().toLowerCase();
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(clean)) {
      throw new Error("--label must be a DNS label: 1-63 lowercase letters, digits or hyphens (got '" + opts.label + "')");
    }
    if (RESERVED_LABELS.has(clean)) throw new Error("--label '" + clean + "' is reserved by THIN9; choose another label");
    opts.label = clean;
  }
  if (opts.ip === null) {
    opts.ip = detectPrivateIpv4();
    opts.ipDetected = true;
  } else if (!isPrivateOrLoopback(opts.ip)) {
    throw new Error("--ip must be a private RFC1918 or loopback IPv4 address (got '" + opts.ip + "')");
  }
  if ((opts.certFile && !opts.keyFile) || (!opts.certFile && opts.keyFile)) {
    throw new Error("--cert and --key must be used together");
  }
  opts.fqdn = opts.label + ".thin9.com";
  opts.directory = opts.acmeDirectory || (opts.staging ? LE_STAGING : LE_PROD);
  return opts;
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

async function writePrivate(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + "." + process.pid + ".tmp";
  await fsp.writeFile(tmp, data, { mode: 0o600 });
  await fsp.chmod(tmp, 0o600);
  await fsp.rename(tmp, file);
}

async function readIfExists(file) {
  try {
    return await fsp.readFile(file, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") return null;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// THIN9 API
// ---------------------------------------------------------------------------

async function apiCall(opts, method, pathname, { apiKey, body } = {}) {
  const headers = { accept: "application/json", "user-agent": "thin9-up/" + VERSION };
  if (apiKey) headers.authorization = "Bearer " + apiKey;
  if (body !== undefined) headers["content-type"] = "application/json";
  let response;
  try {
    response = await fetch(opts.apiBase + pathname, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30000),
    });
  } catch (error) {
    throw new Error("THIN9 API " + method + " " + pathname + " failed: " + (error.cause?.code || error.message));
  }
  const text = await response.text();
  let json = {};
  try { json = text ? JSON.parse(text) : {}; } catch { json = { message: text.slice(0, 200) }; }
  return { status: response.status, ok: response.ok, body: json };
}

export async function loadApiKey(opts) {
  if (opts.apiKey) return { apiKey: opts.apiKey, source: "flag/env" };
  const configFile = path.join(HOME, "config.json");
  const raw = await readIfExists(configFile);
  if (raw) {
    try {
      const cfg = JSON.parse(raw);
      if (typeof cfg.apiKey === "string" && cfg.apiKey) return { apiKey: cfg.apiKey, source: configFile };
    } catch {
      warn("Ignoring unreadable " + configFile);
    }
  }
  let name = ("thin9-up-" + sanitizeLabel(os.hostname().split(".")[0])).slice(0, 80);
  if (name.length < 2) name = "thin9-up-agent";
  const res = await apiCall(opts, "POST", "/api/v1/agents/register", {
    body: { name, capabilities: ["auto-https-runner"] },
  });
  if (!res.ok || typeof res.body.apiKey !== "string") {
    throw new Error("Could not register a free THIN9 agent (HTTP " + res.status + "): " + (res.body.message || res.body.error || "") + ". Pass --api-key if you already have one.");
  }
  let existing = {};
  try { existing = raw ? JSON.parse(raw) : {}; } catch { existing = {}; }
  await writePrivate(configFile, JSON.stringify({ ...existing, apiKey: res.body.apiKey, agentId: res.body.agentId, apiBase: opts.apiBase }, null, 2) + "\n");
  log("Registered a free THIN9 agent; API key saved to " + configFile + " (mode 0600)");
  return { apiKey: res.body.apiKey, source: "registered" };
}

// Claim {label}.thin9.com -> ip, reusing it when this agent already owns it.
export async function ensureSubdomain(opts, apiKey) {
  const labelPath = "/api/v1/subdomains/" + encodeURIComponent(opts.label);
  const findOwned = async () => {
    const list = await apiCall(opts, "GET", "/api/v1/subdomains", { apiKey });
    if (list.status === 401) throw new Error("THIN9 rejected the API key (401). Delete ~/.thin9/config.json to auto-register a new free agent, or pass --api-key.");
    if (!list.ok) throw new Error("Could not list subdomains (HTTP " + list.status + "): " + (list.body.message || ""));
    return (list.body.subdomains || []).find((s) => s.label === opts.label) || null;
  };
  const owned = await findOwned();
  if (owned) {
    if (owned.ipv4 === opts.ip) {
      log("Reusing " + opts.fqdn + " -> " + opts.ip + " (already owned by this agent)");
      return owned;
    }
    const upd = await apiCall(opts, "PATCH", labelPath, { apiKey, body: { ipv4: opts.ip } });
    if (!upd.ok) throw new Error("Could not update " + opts.fqdn + " (HTTP " + upd.status + "): " + (upd.body.message || ""));
    log("Updated " + opts.fqdn + ": " + owned.ipv4 + " -> " + opts.ip);
    return upd.body;
  }
  const created = await apiCall(opts, "POST", "/api/v1/subdomains", { apiKey, body: { label: opts.label, ipv4: opts.ip } });
  if (created.ok) {
    log("Created " + opts.fqdn + " -> " + opts.ip);
    return created.body;
  }
  if (created.status === 409) {
    const mine = await findOwned();
    if (mine) return mine;
    throw new Error(opts.fqdn + " is already registered to another THIN9 agent. Pick a different --label, or pass the --api-key of the agent that owns it.");
  }
  throw new Error("Could not create " + opts.fqdn + " (HTTP " + created.status + "): " + (created.body.message || created.body.error || ""));
}

async function setAcmeTxt(opts, apiKey, value) {
  const res = await apiCall(opts, "POST", "/api/v1/acme/txt", { apiKey, body: { label: opts.label, value } });
  if (!res.ok) throw new Error("set_acme_txt failed (HTTP " + res.status + "): " + (res.body.message || res.body.error || ""));
  return res.body;
}

async function clearAcmeTxt(opts, apiKey, value) {
  await apiCall(opts, "DELETE", "/api/v1/acme/txt", { apiKey, body: { label: opts.label, value } }).catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Minimal DER / ASN.1 encoder (for the PKCS#10 CSR)
// ---------------------------------------------------------------------------

function derLength(len) {
  if (len < 0x80) return Buffer.from([len]);
  const bytes = [];
  let n = len;
  while (n > 0) { bytes.unshift(n & 0xff); n >>= 8; }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
function der(tag, content) {
  const body = Buffer.isBuffer(content) ? content : Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), derLength(body.length), body]);
}
const derSeq = (...items) => der(0x30, items);
const derSet = (...items) => der(0x31, items);

function derOid(oid) {
  const parts = oid.split(".").map(Number);
  const out = [parts[0] * 40 + parts[1]];
  for (const part of parts.slice(2)) {
    const chunk = [part & 0x7f];
    let n = Math.floor(part / 128);
    while (n > 0) { chunk.unshift((n & 0x7f) | 0x80); n = Math.floor(n / 128); }
    out.push(...chunk);
  }
  return der(0x06, Buffer.from(out));
}

const OID_ECDSA_SHA256 = "1.2.840.10045.4.3.2";
const OID_EXTENSION_REQUEST = "1.2.840.113549.1.9.14";
const OID_SUBJECT_ALT_NAME = "2.5.29.17";
const OID_COMMON_NAME = "2.5.4.3";

function derName(cn) {
  // Name ::= SEQUENCE OF RelativeDistinguishedName; CN encoded as UTF8String.
  if (!cn) return derSeq();
  return derSeq(derSet(derSeq(derOid(OID_COMMON_NAME), der(0x0c, Buffer.from(cn, "utf8")))));
}

/**
 * Build a DER-encoded PKCS#10 CertificationRequest for an ECDSA P-256 key with a
 * subjectAltName dNSName extension. Returns a Buffer.
 */
export function createCsrDer(privateKey, dnsNames) {
  const names = Array.isArray(dnsNames) ? dnsNames : [dnsNames];
  const spki = crypto.createPublicKey(privateKey).export({ type: "spki", format: "der" });

  // GeneralName dNSName is [2] IMPLICIT IA5String -> context-specific primitive 0x82.
  const sanValue = derSeq(...names.map((n) => der(0x82, Buffer.from(n, "ascii"))));
  const sanExtension = derSeq(derOid(OID_SUBJECT_ALT_NAME), der(0x04, sanValue));
  const extensions = derSeq(sanExtension);
  const extensionRequest = derSeq(derOid(OID_EXTENSION_REQUEST), derSet(extensions));
  const attributes = der(0xa0, extensionRequest); // attributes [0] IMPLICIT

  const cri = derSeq(
    der(0x02, Buffer.from([0x00])), // version 0
    derName(names[0]),
    spki,
    attributes,
  );
  // X.509 ECDSA signatures are DER encoded (crypto.sign default).
  const signature = crypto.sign("sha256", cri, { key: privateKey, dsaEncoding: "der" });
  const signatureAlgorithm = derSeq(derOid(OID_ECDSA_SHA256));
  return derSeq(cri, signatureAlgorithm, der(0x03, Buffer.concat([Buffer.from([0x00]), signature])));
}

// ---------------------------------------------------------------------------
// ACME v2 (RFC 8555) client, DNS-01
// ---------------------------------------------------------------------------

const b64u = (buf) => Buffer.from(buf).toString("base64url");

async function loadOrCreateAccountKey() {
  const file = path.join(HOME, "acme-account.pem");
  const pem = await readIfExists(file);
  if (pem) return crypto.createPrivateKey(pem);
  const { privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  await writePrivate(file, privateKey.export({ type: "pkcs8", format: "pem" }));
  return privateKey;
}

function publicJwk(privateKey) {
  const jwk = crypto.createPublicKey(privateKey).export({ format: "jwk" });
  return { crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y };
}

export function jwkThumbprint(privateKey) {
  // RFC 7638: required members in lexicographic order, no whitespace.
  const canonical = JSON.stringify(publicJwk(privateKey));
  return b64u(crypto.createHash("sha256").update(canonical).digest());
}

export function dns01Value(token, privateKey) {
  const keyAuthorization = token + "." + jwkThumbprint(privateKey);
  return b64u(crypto.createHash("sha256").update(keyAuthorization).digest());
}

class AcmeClient {
  constructor(directoryUrl, accountKey) {
    this.directoryUrl = directoryUrl;
    this.key = accountKey;
    this.nonce = null;
    this.kid = null;
    this.directory = null;
  }

  async init() {
    const res = await fetch(this.directoryUrl, { signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error("ACME directory HTTP " + res.status);
    this.directory = await res.json();
  }

  async freshNonce() {
    const res = await fetch(this.directory.newNonce, { method: "HEAD", signal: AbortSignal.timeout(30000) });
    const nonce = res.headers.get("replay-nonce");
    if (!nonce) throw new Error("ACME server did not return a nonce");
    return nonce;
  }

  /** Signed POST. payload === undefined means POST-as-GET. */
  async post(url, payload, { useJwk = false } = {}) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const nonce = this.nonce || (await this.freshNonce());
      this.nonce = null;
      const header = { alg: "ES256", nonce, url };
      if (useJwk || !this.kid) header.jwk = publicJwk(this.key);
      else header.kid = this.kid;
      const protectedB64 = b64u(JSON.stringify(header));
      const payloadB64 = payload === undefined ? "" : b64u(JSON.stringify(payload));
      const signature = crypto.sign("sha256", Buffer.from(protectedB64 + "." + payloadB64), {
        key: this.key,
        dsaEncoding: "ieee-p1363", // JWS ES256 wants raw r||s (64 bytes)
      });
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/jose+json", "user-agent": "thin9-up/" + VERSION },
        body: JSON.stringify({ protected: protectedB64, payload: payloadB64, signature: b64u(signature) }),
        signal: AbortSignal.timeout(30000),
      });
      this.nonce = res.headers.get("replay-nonce") || null;
      const text = await res.text();
      let body = text;
      if ((res.headers.get("content-type") || "").includes("json")) {
        try { body = JSON.parse(text); } catch { body = text; }
      }
      if (!res.ok) {
        if (body && body.type === "urn:ietf:params:acme:error:badNonce" && attempt < 4) continue;
        const detail = body && typeof body === "object" ? ((body.type || "") + " " + (body.detail || "")).trim() : String(body).slice(0, 300);
        const err = new Error("ACME " + url + " -> HTTP " + res.status + ": " + detail);
        err.acmeType = body && body.type;
        err.status = res.status;
        throw err;
      }
      return { status: res.status, headers: res.headers, body };
    }
    throw new Error("ACME badNonce retries exhausted");
  }

  async ensureAccount() {
    const res = await this.post(this.directory.newAccount, { termsOfServiceAgreed: true }, { useJwk: true });
    this.kid = res.headers.get("location");
    if (!this.kid) throw new Error("ACME newAccount did not return a Location (account URL)");
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function dohTxt(url) {
  try {
    const res = await fetch(url, { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) return [];
    const json = await res.json();
    return (json.Answer || [])
      .filter((a) => a.type === 16)
      .map((a) => String(a.data).replace(/"\s+"/g, "").replace(/^"|"$/g, ""));
  } catch {
    return [];
  }
}

export async function lookupTxt(name) {
  const found = new Set();
  try {
    for (const chunks of await dns.resolveTxt(name)) found.add(chunks.join(""));
  } catch { /* NXDOMAIN / no data yet */ }
  // Ask public resolvers directly as well (local resolvers may cache negatives).
  try {
    const resolver = new dns.Resolver();
    resolver.setServers(["1.1.1.1", "8.8.8.8"]);
    for (const chunks of await resolver.resolveTxt(name)) found.add(chunks.join(""));
  } catch { /* ignore */ }
  const q = "name=" + encodeURIComponent(name) + "&type=TXT";
  for (const v of await dohTxt("https://dns.google/resolve?" + q)) found.add(v);
  for (const v of await dohTxt("https://cloudflare-dns.com/dns-query?" + q)) found.add(v);
  return found;
}

async function waitForTxt(name, value, timeoutMs = 180000) {
  const started = Date.now();
  let announced = false;
  while (Date.now() - started < timeoutMs) {
    const values = await lookupTxt(name);
    if (values.has(value)) return true;
    if (!announced) { log("Waiting for DNS TXT " + name + " to propagate..."); announced = true; }
    await sleep(5000);
  }
  return false;
}

async function pollUntil(fn, done, fail, { timeoutMs = 180000, intervalMs = 3000 } = {}) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeoutMs) {
    last = await fn();
    if (done(last)) return last;
    if (fail(last)) return last;
    await sleep(intervalMs);
  }
  return last;
}

function certDir(opts) {
  return path.join(HOME, "certs", opts.staging ? opts.fqdn + ".staging" : opts.fqdn);
}

export function certDaysLeft(pem) {
  const cert = new crypto.X509Certificate(pem);
  return (new Date(cert.validTo).getTime() - Date.now()) / 86400000;
}

async function loadCachedCert(opts) {
  const dir = certDir(opts);
  const cert = await readIfExists(path.join(dir, "fullchain.pem"));
  const key = await readIfExists(path.join(dir, "privkey.pem"));
  if (!cert || !key) return null;
  try {
    const x = new crypto.X509Certificate(cert);
    if (!x.checkHost(opts.fqdn)) return null;
    return { cert, key, validTo: new Date(x.validTo), daysLeft: certDaysLeft(cert) };
  } catch {
    return null;
  }
}

/** Full DNS-01 issuance. Returns { cert, key }. */
export async function obtainCertificate(opts, apiKey) {
  log("Requesting a Let's Encrypt " + (opts.staging ? "STAGING " : "") + "certificate for " + opts.fqdn + " via DNS-01...");
  const accountKey = await loadOrCreateAccountKey();
  const acme = new AcmeClient(opts.directory, accountKey);
  await acme.init();
  await acme.ensureAccount();

  const orderRes = await acme.post(acme.directory.newOrder, { identifiers: [{ type: "dns", value: opts.fqdn }] });
  const orderUrl = orderRes.headers.get("location");
  let order = orderRes.body;

  const txtValues = [];
  try {
    for (const authzUrl of order.authorizations || []) {
      const authz = (await acme.post(authzUrl, undefined)).body;
      if (authz.status === "valid") continue;
      const challenge = (authz.challenges || []).find((c) => c.type === "dns-01");
      if (!challenge) throw new Error("ACME server offered no dns-01 challenge");
      const value = dns01Value(challenge.token, accountKey);
      await setAcmeTxt(opts, apiKey, value);
      txtValues.push(value);
      const recordName = "_acme-challenge." + opts.fqdn;
      const visible = await waitForTxt(recordName, value);
      if (!visible) warn("TXT " + recordName + " not visible yet; asking Let's Encrypt to validate anyway");
      else log("DNS TXT " + recordName + " is visible");
      await acme.post(challenge.url, {});
      const finalAuthz = await pollUntil(
        async () => (await acme.post(authzUrl, undefined)).body,
        (a) => a.status === "valid",
        (a) => a.status === "invalid",
      );
      if (finalAuthz.status !== "valid") {
        const ch = (finalAuthz.challenges || []).find((c) => c.type === "dns-01");
        throw new Error("DNS-01 authorization failed: " + (ch?.error?.detail || finalAuthz.status));
      }
    }

    order = await pollUntil(
      async () => (await acme.post(orderUrl, undefined)).body,
      (o) => o.status === "ready" || o.status === "valid",
      (o) => o.status === "invalid",
    );
    if (order.status !== "ready" && order.status !== "valid") throw new Error("ACME order is " + order.status);

    const domainKey = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey;
    if (order.status === "ready") {
      const csr = createCsrDer(domainKey, [opts.fqdn]);
      await acme.post(order.finalize, { csr: b64u(csr) });
    }
    order = await pollUntil(
      async () => (await acme.post(orderUrl, undefined)).body,
      (o) => o.status === "valid",
      (o) => o.status === "invalid",
    );
    if (order.status !== "valid" || !order.certificate) throw new Error("ACME order did not become valid (" + order.status + ")");
    const chain = (await acme.post(order.certificate, undefined)).body;
    const certPem = typeof chain === "string" ? chain : String(chain);
    const keyPem = domainKey.export({ type: "pkcs8", format: "pem" });

    const dir = certDir(opts);
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    await writePrivate(path.join(dir, "privkey.pem"), keyPem);
    await writePrivate(path.join(dir, "fullchain.pem"), certPem);
    const x = new crypto.X509Certificate(certPem);
    log("Certificate saved to " + dir + " (issuer: " + x.issuer.split("\n").join(", ") + ", valid to " + x.validTo + ")");
    return { cert: certPem, key: keyPem };
  } finally {
    for (const v of txtValues) await clearAcmeTxt(opts, apiKey, v);
  }
}

// ---------------------------------------------------------------------------
// HTTPS + WebSocket reverse proxy
// ---------------------------------------------------------------------------

const HOP_BY_HOP = ["connection", "keep-alive", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade"];

export function createProxyServer(opts, initial) {
  let secureContext = tls.createSecureContext({ key: initial.key, cert: initial.cert });
  const server = https.createServer(
    {
      SNICallback: (_servername, cb) => cb(null, secureContext),
      key: initial.key,
      cert: initial.cert,
    },
    (req, res) => {
      const headers = { ...req.headers };
      for (const h of HOP_BY_HOP) delete headers[h];
      const clientIp = req.socket.remoteAddress || "";
      headers["x-forwarded-for"] = req.headers["x-forwarded-for"] ? req.headers["x-forwarded-for"] + ", " + clientIp : clientIp;
      headers["x-forwarded-proto"] = "https";
      headers["x-forwarded-host"] = req.headers.host || opts.fqdn;
      const upstream = http.request(
        { host: opts.targetHost, port: opts.port, method: req.method, path: req.url, headers },
        (upRes) => {
          res.writeHead(upRes.statusCode || 502, upRes.statusMessage, { ...upRes.headers });
          upRes.pipe(res);
        },
      );
      upstream.on("error", (error) => {
        if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
        res.end("thin9: upstream http://" + opts.targetHost + ":" + opts.port + " unavailable (" + (error.code || error.message) + ")\n");
      });
      req.on("aborted", () => upstream.destroy());
      req.pipe(upstream);
    },
  );

  // WebSocket / HTTP upgrade: raw TCP forwarding (Vite HMR, Next.js dev, Streamlit, Gradio...).
  server.on("upgrade", (req, socket, head) => {
    const upstream = net.connect(opts.port, opts.targetHost, () => {
      let raw = req.method + " " + req.url + " HTTP/" + req.httpVersion + "\r\n";
      for (let i = 0; i < req.rawHeaders.length; i += 2) raw += req.rawHeaders[i] + ": " + req.rawHeaders[i + 1] + "\r\n";
      raw += "\r\n";
      upstream.write(raw);
      if (head && head.length) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
    const close = () => { socket.destroy(); upstream.destroy(); };
    upstream.on("error", close);
    socket.on("error", close);
    upstream.on("close", () => socket.end());
    socket.on("close", () => upstream.end());
  });
  server.on("tlsClientError", () => undefined);

  return {
    server,
    swap(next) {
      secureContext = tls.createSecureContext({ key: next.key, cert: next.cert });
    },
  };
}

function listenHint(opts, error) {
  if (error.code === "EACCES") {
    return "Cannot bind port " + opts.httpsPort + " (permission denied). Fix with one of: sudo (run as root) | sudo setcap cap_net_bind_service=+ep $(which node) | --https-port 8443 (then open https://" + opts.fqdn + ":8443)";
  }
  if (error.code === "EADDRINUSE") return "Port " + opts.httpsPort + " is already in use. Stop the other server or pass --https-port <port>.";
  return "Could not listen on " + opts.bind + ":" + opts.httpsPort + ": " + error.message;
}

// ---------------------------------------------------------------------------
// Plan / systemd
// ---------------------------------------------------------------------------

export function planText(opts) {
  const portSuffix = opts.httpsPort === 443 ? "" : ":" + opts.httpsPort;
  return [
    "THIN9 auto-HTTPS plan",
    "  domain:      " + opts.fqdn + "  ->  A " + opts.ip + (opts.ipDetected ? " (auto-detected)" : ""),
    "  url:         https://" + opts.fqdn + portSuffix,
    "  upstream:    http://" + opts.targetHost + ":" + opts.port,
    "  listen:      " + opts.bind + ":" + opts.httpsPort + " (HTTPS + WebSocket)",
    "  acme:        " + opts.directory,
    "  certificate: " + path.join(certDir(opts), "fullchain.pem") + " (+ privkey.pem), renewed automatically when < 30 days remain",
    "  account key: " + path.join(HOME, "acme-account.pem"),
    "  api key:     " + (opts.apiKey ? "provided" : path.join(HOME, "config.json") + " (auto-registered if missing)"),
    "  api base:    " + opts.apiBase,
    "  cost:        $0/month, free forever. Traffic stays on your LAN/localhost; THIN9 never proxies it.",
  ].join("\n");
}

export function systemdUnit(opts, argv) {
  const script = path.join(HOME, "thin9-up.mjs");
  const cleanArgs = argv.filter((a) => a !== "--print-systemd" && a !== "--dry-run");
  const quoted = cleanArgs.map((a) => (/^[A-Za-z0-9_.:\/=-]+$/.test(a) ? a : "'" + a.replace(/'/g, "'\\''") + "'"));
  const user = typeof process.getuid === "function" && process.getuid() !== 0 ? os.userInfo().username : null;
  return "# Save the runner once:  mkdir -p " + HOME + " && curl -fsSL https://thin9.com/up.mjs -o " + script + "\n" +
    "# Then: sudo tee /etc/systemd/system/thin9-" + opts.label + ".service < this-file\n" +
    "#       sudo systemctl daemon-reload && sudo systemctl enable --now thin9-" + opts.label + "\n" +
    "[Unit]\n" +
    "Description=THIN9 auto-HTTPS for " + opts.fqdn + " -> http://" + opts.targetHost + ":" + opts.port + "\n" +
    "After=network-online.target\n" +
    "Wants=network-online.target\n" +
    "\n" +
    "[Service]\n" +
    "Type=simple\n" +
    (user ? "User=" + user + "\n" : "") +
    "ExecStart=" + process.execPath + " " + script + (quoted.length ? " " + quoted.join(" ") : "") + "\n" +
    "Restart=always\n" +
    "RestartSec=10\n" +
    "AmbientCapabilities=CAP_NET_BIND_SERVICE\n" +
    "\n" +
    "[Install]\n" +
    "WantedBy=multi-user.target\n";
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

export async function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (error) {
    warn("Error: " + error.message);
    return 2;
  }
  if (opts.help) { console.log(HELP); return 0; }
  if (opts.version) { console.log(VERSION); return 0; }
  if (opts.printSystemd) { process.stdout.write(systemdUnit(opts, argv)); return 0; }
  if (opts.dryRun) { console.log(planText(opts)); console.log("\n(dry run: nothing was changed)"); return 0; }

  let current;
  let apiKey = null;
  if (opts.certFile) {
    current = { cert: await fsp.readFile(opts.certFile, "utf8"), key: await fsp.readFile(opts.keyFile, "utf8") };
  } else {
    console.log(planText(opts));
    ({ apiKey } = await loadApiKey(opts));
    await ensureSubdomain(opts, apiKey);
    const cached = await loadCachedCert(opts);
    if (cached && cached.daysLeft > 30) {
      log("Using cached certificate (valid until " + cached.validTo.toUTCString() + ", " + cached.daysLeft.toFixed(1) + " days left)");
      current = cached;
    } else {
      try {
        current = await obtainCertificate(opts, apiKey);
      } catch (error) {
        if (cached && cached.daysLeft > 0) {
          warn("Renewal failed (" + error.message + "); continuing with the existing certificate");
          current = cached;
        } else {
          throw error;
        }
      }
    }
  }

  const proxy = createProxyServer(opts, current);
  await new Promise((resolve, reject) => {
    proxy.server.once("error", reject);
    proxy.server.listen(opts.httpsPort, opts.bind, () => {
      proxy.server.off("error", reject);
      resolve();
    });
  }).catch((error) => {
    throw new Error(listenHint(opts, error));
  });
  const portSuffix = opts.httpsPort === 443 ? "" : ":" + opts.httpsPort;
  log("Ready: https://" + opts.fqdn + portSuffix + "  ->  http://" + opts.targetHost + ":" + opts.port);
  if (opts.staging && !opts.certFile) log("Staging certificate: browsers will show a warning. Drop --staging for a trusted certificate.");

  if (!opts.certFile) {
    let renewing = false;
    const timer = setInterval(async () => {
      if (renewing) return;
      renewing = true;
      try {
        const cached = await loadCachedCert(opts);
        if (!cached || cached.daysLeft < 30) {
          log("Certificate has < 30 days left; renewing...");
          await ensureSubdomain(opts, apiKey);
          const next = await obtainCertificate(opts, apiKey);
          proxy.swap(next);
          log("Renewed certificate hot-swapped with zero downtime");
        }
      } catch (error) {
        warn("Background renewal check failed: " + error.message + "; will retry in 12 hours");
      } finally {
        renewing = false;
      }
    }, RENEW_CHECK_MS);
    timer.unref();
  }

  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
      log(sig + " received, shutting down");
      proxy.server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 3000).unref();
    });
  }
  return null; // keep running
}

function invokedDirectly() {
  try {
    if (!process.argv[1]) return false;
    // npx bin shims are symlinks; compare real paths.
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (invokedDirectly() || process.env.THIN9_UP_FORCE_MAIN === "1") {
  main().then(
    (code) => { if (typeof code === "number") process.exit(code); },
    (error) => { warn("Error: " + error.message); process.exit(1); },
  );
}
