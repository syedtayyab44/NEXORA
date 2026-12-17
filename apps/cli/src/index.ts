#!/usr/bin/env node
import { openDatabase } from "@orbita/db";

const [command = "help", ...args] = process.argv.slice(2);
const apiUrl = (process.env.ORBITA_API_URL ?? `http://${process.env.API_HOST ?? "127.0.0.1"}:${process.env.API_PORT ?? "3001"}`)
  .replace(/\/+$/, "");

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${apiUrl}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers }
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({ error: "API request failed." })) as { error?: string };
    throw new Error(body.error ?? `API responded with HTTP ${response.status}.`);
  }
  return response.json() as Promise<T>;
}

if (command === "init") {
  const { sqlite } = await openDatabase();
  sqlite.close();
  console.log("Orbita database initialized.");
} else if (command === "status") {
  try {
    const body = await apiRequest<{ status: string }>("/api/health");
    console.log(`API: ${body.status}`);
  } catch (error) {
    console.error(`API unavailable at ${apiUrl}:`, error instanceof Error ? error.message : "request failed");
    process.exitCode = 1;
  }
} else if (command === "notify") {
  const token = process.env.ORBITA_NOTIFY_TOKEN;
  const message = args.join(" ").trim();
  if (!message) {
    console.error("Usage: orbita notify <message>");
    process.exitCode = 2;
  } else if (!token) {
    console.error("Set ORBITA_NOTIFY_TOKEN to a notification app token created in Orbita.");
    process.exitCode = 1;
  } else {
    try {
      const result = await apiRequest<{ id: string; status: string }>("/api/notify", {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify({ message })
      });
      console.log(`Notification ${result.status}: ${result.id}`);
    } catch (error) {
      console.error("Notification failed:", error instanceof Error ? error.message : "request failed");
      process.exitCode = 1;
    }
  }
} else if (command === "scan") {
  const target = args.join(" ").trim();
  if (!target) {
    console.error("Usage: orbita scan <url>");
    process.exitCode = 2;
  } else if (!process.env.ORBITA_SESSION_COOKIE) {
    console.error("Set ORBITA_SESSION_COOKIE to an authenticated Orbita session cookie to save scan history.");
    process.exitCode = 1;
  } else {
    try {
      const result = await apiRequest<{ riskScore: number; explanations: string[] }>("/api/security/phishing-scans", {
        method: "POST",
        headers: { cookie: process.env.ORBITA_SESSION_COOKIE },
        body: JSON.stringify({ text: target })
      });
      console.log(`Phishing risk: ${result.riskScore}/100`);
      for (const explanation of result.explanations) console.log(`- ${explanation}`);
      if (!result.explanations.length) console.log("No common phishing indicators were found.");
    } catch (error) {
      console.error("Scan failed:", error instanceof Error ? error.message : "request failed");
      process.exitCode = 1;
    }
  }
} else {
  console.log("Orbita CLI\n\nCommands:\n  init                 Initialize the local SQLite database\n  status               Check the local API health endpoint\n  notify <message>     Send a notification using ORBITA_NOTIFY_TOKEN\n  scan <url>           Analyze a URL locally and save history (requires ORBITA_SESSION_COOKIE)\n  help                 Show this help");
  if (command !== "help") process.exitCode = 2;
}
