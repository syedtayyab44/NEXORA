import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import http from "node:http";
import https from "node:https";
import ipaddr from "ipaddr.js";

type ResolvedAddress = { address: string; family: number };
type Resolver = (hostname: string) => Promise<ResolvedAddress[]>;

export type WebsiteAuditResult = {
  finalUrl: string;
  isHttps: boolean;
  statusCode: number;
  responseTimeMs: number;
  title: string | null;
  metaDescription: string | null;
  contactPagePresent: boolean;
};

const responseLimit = 1024 * 1024;
const timeoutMs = 7_000;

function isPublicAddress(address: string): boolean {
  try {
    return ipaddr.process(address).range() === "unicast";
  } catch {
    return false;
  }
}

export function validateAuditUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("Enter a valid website URL.");
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Only public HTTP or HTTPS website URLs without credentials can be audited.");
  }
  if ((url.port && url.port !== "80" && url.port !== "443") || (url.protocol === "https:" && url.port === "80") ||
      (url.protocol === "http:" && url.port === "443")) {
    throw new Error("Website audits only support the standard HTTP and HTTPS ports.");
  }
  if (!hostname || hostname === "localhost" ||
      [".localhost", ".local", ".internal", ".test", ".invalid", ".example"].some((suffix) => hostname.endsWith(suffix))) {
    throw new Error("Local and reserved hostnames cannot be audited.");
  }
  if (isIP(hostname) && !isPublicAddress(hostname)) {
    throw new Error("Private, loopback, link-local, and reserved IP addresses cannot be audited.");
  }
  return url;
}

async function defaultResolver(hostname: string): Promise<ResolvedAddress[]> {
  if (isIP(hostname)) return [{ address: hostname, family: isIP(hostname) }];
  return dnsLookup(hostname, { all: true, verbatim: true });
}

export async function resolvePublicAddresses(url: URL, resolver: Resolver = defaultResolver): Promise<ResolvedAddress[]> {
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = await resolver(hostname);
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
    throw new Error("The website resolves to a private, loopback, link-local, or reserved address.");
  }
  return addresses;
}

function extractHtml(html: string) {
  const title = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1]
    ?.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300) ?? null;
  const meta = html.match(/<meta\b(?=[^>]*\bname\s*=\s*["']description["'])(?=[^>]*\bcontent\s*=\s*["']([^"']*)["'])[^>]*>/i);
  const metaDescription = meta?.[1]?.replace(/\s+/g, " ").trim().slice(0, 500) ?? null;
  const contactPagePresent = /href\s*=\s*["'][^"']*(?:contact|about)(?:[^"']*)["']/i.test(html);
  return { title, metaDescription, contactPagePresent };
}

function requestPage(url: URL, address: ResolvedAddress): Promise<{ statusCode: number; body: string; elapsed: number; location?: string }> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const hostname = url.hostname.replace(/^\[|\]$/g, "");
    const hostHeader = isIP(hostname) === 6 ? `[${hostname}]` : hostname;
    const transport = url.protocol === "https:" ? https : http;
    const request = transport.request({
      protocol: url.protocol,
      hostname: address.address,
      family: address.family,
      port: url.protocol === "https:" ? 443 : 80,
      path: `${url.pathname}${url.search}`,
      method: "GET",
      servername: url.protocol === "https:" && !isIP(hostname) ? hostname : undefined,
      headers: { host: hostHeader, accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1", "user-agent": "Orbita-Website-Audit/1.0" },
      timeout: timeoutMs,
      maxHeaderSize: 16 * 1024
    }, (response) => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > responseLimit) {
          response.destroy(new Error("Website response exceeded the 1 MB audit limit."));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => resolve({
        statusCode: response.statusCode ?? 0,
        body: Buffer.concat(chunks).toString("utf8"),
        elapsed: Date.now() - started,
        location: response.headers.location
      }));
      response.on("error", reject);
    });
    request.on("timeout", () => request.destroy(new Error("Website audit timed out.")));
    request.on("error", reject);
    request.end();
  });
}

export async function auditWebsite(rawUrl: string, resolver: Resolver = defaultResolver): Promise<WebsiteAuditResult> {
  let url = validateAuditUrl(rawUrl);
  let responseTimeMs = 0;
  let statusCode = 0;
  let body = "";

  for (let redirectCount = 0; redirectCount <= 3; redirectCount += 1) {
    const addresses = await resolvePublicAddresses(url, resolver);
    const result = await requestPage(url, addresses[0]!);
    responseTimeMs += result.elapsed;
    statusCode = result.statusCode;
    if (statusCode >= 300 && statusCode < 400 && result.location) {
      if (redirectCount === 3) throw new Error("Website redirected too many times.");
      const redirectedUrl = validateAuditUrl(new URL(result.location, url).toString());
      if (url.protocol === "https:" && redirectedUrl.protocol !== "https:") {
        throw new Error("HTTPS redirects to insecure HTTP are not followed.");
      }
      url = redirectedUrl;
      continue;
    }
    body = result.body;
    break;
  }

  const extracted = /<html\b|<!doctype\s+html/i.test(body) ? extractHtml(body) : {
    title: null,
    metaDescription: null,
    contactPagePresent: false
  };
  return {
    finalUrl: url.toString(),
    isHttps: url.protocol === "https:",
    statusCode,
    responseTimeMs,
    ...extracted
  };
}
