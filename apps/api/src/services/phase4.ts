import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";

type Address = { address: string; family: number };
type HttpOptions = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  headers?: Record<string, string>;
  body?: string;
  allowLocal?: boolean;
  requireHttps?: boolean;
  timeoutMs?: number;
  maxResponseBytes?: number;
};

export type SafeHttpResponse = {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  elapsedMs: number;
  finalUrl: string;
};

function isLocalAddress(address: string) {
  try {
    return ["private", "loopback", "linkLocal", "uniqueLocal"].includes(ipaddr.process(address).range());
  } catch {
    return false;
  }
}

function isPublicAddress(address: string) {
  try {
    return ipaddr.process(address).range() === "unicast";
  } catch {
    return false;
  }
}

function allowedHosts() {
  return new Set((process.env.ORBITA_HTTP_ALLOWED_HOSTS ?? "")
    .split(",").map((host) => host.trim().toLowerCase().replace(/\.$/, "")).filter(Boolean));
}

async function lookupAddresses(hostname: string): Promise<Address[]> {
  const unwrapped = hostname.replace(/^\[|\]$/g, "");
  const family = isIP(unwrapped);
  return family ? [{ address: unwrapped, family }] : dnsLookup(unwrapped, { all: true, verbatim: true });
}

export async function assertSafeOutboundUrl(rawUrl: string, allowLocal = false, requireHttps = false): Promise<{ url: URL; address: Address }> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("Enter a valid HTTP(S) URL.");
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Only HTTP(S) URLs without embedded credentials are allowed.");
  }
  if (requireHttps && url.protocol !== "https:") throw new Error("This integration requires HTTPS.");
  const addresses = await lookupAddresses(hostname);
  if (!addresses.length) throw new Error("The destination did not resolve to an IP address.");
  const localTarget = addresses.every(({ address }) => isLocalAddress(address));
  const nonstandardPort = Boolean(url.port) && !((url.protocol === "https:" && url.port === "443") ||
    (url.protocol === "http:" && url.port === "80"));
  if (localTarget) {
    if (!allowLocal || process.env.ORBITA_DEV_ALLOW_PRIVATE_TARGETS !== "true") {
      throw new Error("Private, loopback, and link-local targets require explicit local-target consent and ORBITA_DEV_ALLOW_PRIVATE_TARGETS=true.");
    }
    if ([".localhost", ".local", ".internal", ".test", ".invalid", ".example"].some((suffix) => hostname.endsWith(suffix)) ||
        hostname === "localhost" || hostname === "0.0.0.0") {
      if (!allowLocal) throw new Error("Reserved local hostnames are not allowed.");
    }
  } else {
    if (addresses.some(({ address }) => !isPublicAddress(address))) {
      throw new Error("The destination resolves to a private, loopback, link-local, or reserved address.");
    }
    if (nonstandardPort) throw new Error("Public destinations are limited to standard HTTP and HTTPS ports.");
    if (!allowedHosts().has(hostname)) throw new Error("The destination host is not in ORBITA_HTTP_ALLOWED_HOSTS.");
  }
  return { url, address: addresses[0]! };
}

function requestPinned(url: URL, address: Address, options: HttpOptions): Promise<SafeHttpResponse> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timeoutMs = options.timeoutMs ?? 8000;
    const hostname = url.hostname.replace(/^\[|\]$/g, "");
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(options.headers ?? {})) {
      if (/^(host|connection|content-length|transfer-encoding|proxy-authorization)$/i.test(name)) continue;
      headers[name] = value;
    }
    const hostHeader = isIP(hostname) === 6 ? `[${hostname}]` : hostname;
    headers.host ??= `${hostHeader}${url.port ? `:${url.port}` : ""}`;
    headers["user-agent"] ??= "Orbita-Health-Check/1.0";
    const transport = url.protocol === "https:" ? https : http;
    const request = transport.request({
      protocol: url.protocol,
      hostname: address.address,
      family: address.family,
      port: url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80,
      path: `${url.pathname}${url.search}`,
      method: options.method,
      servername: url.protocol === "https:" && !isIP(hostname) ? hostname : undefined,
      headers,
      timeout: timeoutMs,
      maxHeaderSize: 16 * 1024
    }, (response) => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > (options.maxResponseBytes ?? 256 * 1024)) {
          response.destroy(new Error("Response exceeded the configured size limit."));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => {
        clearTimeout(totalTimeout);
        const safeHeaders: Record<string, string> = {};
        for (const [name, value] of Object.entries(response.headers)) {
          if (value && !/^(set-cookie|www-authenticate|authorization)$/i.test(name)) {
            safeHeaders[name] = Array.isArray(value) ? value.join(", ") : String(value);
          }
        }
        resolve({
          statusCode: response.statusCode ?? 0,
          headers: safeHeaders,
          body: Buffer.concat(chunks).toString("utf8"),
          elapsedMs: Date.now() - started,
          finalUrl: url.toString()
        });
      });
      response.on("error", (error) => { clearTimeout(totalTimeout); reject(error); });
    });
    const totalTimeout = setTimeout(() => request.destroy(new Error("Outbound request timed out.")), timeoutMs);
    request.on("timeout", () => request.destroy(new Error("Outbound request timed out.")));
    request.on("error", (error) => { clearTimeout(totalTimeout); reject(error); });
    request.end(options.body);
  });
}

export async function safeHttpRequest(rawUrl: string, options: HttpOptions): Promise<SafeHttpResponse> {
  let current = rawUrl;
  let elapsedMs = 0;
  let currentOptions = options;
  for (let redirects = 0; redirects <= 3; redirects += 1) {
    const { url, address } = await assertSafeOutboundUrl(current, currentOptions.allowLocal, currentOptions.requireHttps);
    const response = await requestPinned(url, address, currentOptions);
    elapsedMs += response.elapsedMs;
    if (response.statusCode < 300 || response.statusCode >= 400 || !response.headers.location ||
        options.method !== "GET") {
      return { ...response, elapsedMs };
    }
    if (redirects === 3) throw new Error("The destination redirected too many times.");
    const next = new URL(response.headers.location, url);
    if (url.protocol === "https:" && next.protocol !== "https:") throw new Error("HTTPS redirects to HTTP are blocked.");
    if (url.origin !== next.origin && currentOptions.headers) {
      currentOptions = {
        ...currentOptions,
        headers: Object.fromEntries(Object.entries(currentOptions.headers)
          .filter(([name]) => /^(accept|user-agent)$/i.test(name)))
      };
    }
    current = next.toString();
  }
  throw new Error("The destination redirected too many times.");
}

const knownBrands = ["paypal", "google", "microsoft", "amazon", "apple", "facebook", "instagram", "netflix"];
const urgentTerms = /\b(?:urgent|immediately|verify your (?:account|password)|reset your password|account suspended|confirm your identity|credential|login to restore)\b/i;
const redirectParameter = /(?:[?&](?:url|redirect|redirect_uri|return|return_to|continue|next|target)=)/i;

export function analyzePhishingText(text: string) {
  const explanations = new Set<string>();
  const urls = text.match(/https?:\/\/[^\s<>"')]+/gi) ?? [];
  for (const rawUrl of urls) {
    try {
      const url = new URL(rawUrl.replace(/[.,;!?]+$/, ""));
      const hostname = url.hostname.toLowerCase();
      if (url.protocol === "http:") explanations.add("A link uses insecure HTTP instead of HTTPS.");
      const host = hostname.replace(/^\[|\]$/g, "");
      if (isIP(host)) explanations.add("A link points directly to a numeric IP address.");
      if (hostname.includes("xn--")) explanations.add("A link uses punycode, which can hide lookalike characters.");
      const firstLabel = hostname.split(".")[0] ?? "";
      const compact = firstLabel.replace(/[-_.]/g, "");
      const hasLookalike = knownBrands.some((brand) =>
        (compact.includes(brand) && !hostname.endsWith(`${brand}.com`)) ||
        compact === brand.replace(/o/g, "0").replace(/l/g, "1")
      );
      if (hasLookalike) explanations.add("A domain resembles a well-known brand without using its expected domain.");
    } catch {
      explanations.add("The text contains a malformed or deceptive-looking link.");
    }
  }
  if (redirectParameter.test(text)) explanations.add("A URL contains a redirect parameter that may conceal its final destination.");
  if (urgentTerms.test(text)) explanations.add("Urgent account or credential language is present.");
  if (!urls.length && /(?:password|passcode|one[- ]time code|login credentials)/i.test(text)) {
    explanations.add("The text requests or discusses sensitive authentication information.");
  }

  let score = 0;
  for (const explanation of explanations) {
    if (explanation.includes("insecure HTTP")) score += 20;
    else if (explanation.includes("numeric IP")) score += 25;
    else if (explanation.includes("punycode")) score += 25;
    else if (explanation.includes("resembles")) score += 30;
    else if (explanation.includes("redirect parameter")) score += 15;
    else if (explanation.includes("Urgent")) score += 25;
    else score += 15;
  }
  return { riskScore: Math.min(100, score), explanations: [...explanations] };
}

export function validateBlockRule(kind: "ip" | "user_agent", rawValue: string) {
  const value = rawValue.trim();
  if (kind === "ip") {
    try {
      const [address, prefix] = value.includes("/") ? ipaddr.parseCIDR(value) : [ipaddr.parse(value), undefined];
      return prefix === undefined ? address.toString() : `${address.toString()}/${prefix}`;
    } catch {
      throw new Error("Enter a valid IP address or CIDR range.");
    }
  }
  if (!value || value.length > 300 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error("User-agent rules must be a single line of printable text.");
  }
  return value;
}

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function quoted(value: string) {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function exportBlockRules(rules: Array<{ kind: "ip" | "user_agent"; value: string; enabled: boolean }>) {
  const enabled = rules.filter((rule) => rule.enabled);
  const nginx = [
    "# Orbita defensive block rules",
    ...enabled.flatMap((rule) => rule.kind === "ip"
      ? [`deny ${validateBlockRule("ip", rule.value)};`]
      : [`if ($http_user_agent ~* "${quoted(escapeRegex(validateBlockRule("user_agent", rule.value)))}") { return 403; }`])
  ].join("\n");
  const caddy = [
    "# Orbita defensive block rules",
    ...enabled.flatMap((rule, index) => {
      const matcher = `@orbita_block_${index + 1}`;
      return rule.kind === "ip"
        ? [`${matcher} remote_ip ${validateBlockRule("ip", rule.value)}`, `respond ${matcher} 403`]
        : [`${matcher} header_regexp User-Agent "(?i)${quoted(escapeRegex(validateBlockRule("user_agent", rule.value)))}"`, `respond ${matcher} 403`];
    })
  ].join("\n");
  return { nginx, caddy };
}

export function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]!);
}

export function makeShowcase(title: string, description: string, source: "project" | "brag", format: "html" | "markdown") {
  if (format === "html") {
    const safeTitle = escapeHtml(title);
    const safeDescription = escapeHtml(description);
    const pageTitle = source === "project" ? "Project showcase" : "Weekly progress";
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${safeTitle}</title>
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:760px;margin:10vh auto;padding:0 24px;color:#172033;background:#f4f6fb}main{background:white;border-radius:20px;padding:40px;box-shadow:0 12px 40px #17203318}small{color:#53627c;text-transform:uppercase;letter-spacing:.12em}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}</style></head>
<body><main><small>${pageTitle}</small><h1>${safeTitle}</h1><pre>${safeDescription}</pre></main></body></html>`;
  }
  const safeTitle = title.replace(/[<>]/g, "").replace(/[\r\n]+/g, " ").trim();
  const safeDescription = description.replace(/[<>]/g, "")
    .replace(/\]\(\s*(?:javascript|data|vbscript):[^)]*\)/gi, "](#)");
  return `# ${safeTitle}\n\n${source === "project" ? "Project showcase" : "Weekly progress"}\n\n${safeDescription}`;
}
