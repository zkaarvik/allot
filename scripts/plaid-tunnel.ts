/**
 * `npm run plaid:tunnel`: lets Plaid's Sandbox webhooks reach the dev server, and nothing else.
 *
 * A Cloudflare quick tunnel (`cloudflared tunnel --url`, no account needed) gives a public https
 * address. It points at a small gate on this machine, not at the dev server: the gate forwards only
 * `POST /api/webhooks/plaid` to the dev server and answers 404 to everything else, so the rest of
 * Allot (the dev picker, dev routes, the API) can't be reached through the tunnel. The Worker checks
 * each webhook's Plaid signature, as in production.
 *
 * Prints the address to pass as `webhookBase` to `POST /api/dev/plaid/link`. Stop with Ctrl-C, which
 * closes the tunnel. Development only: Sandbox links made with a webhookBase keep pointing at an
 * address that stops existing when the tunnel closes; Plaid just fails to deliver to it.
 */
import { spawn } from "node:child_process";
import http from "node:http";
import type { Readable } from "node:stream";

const DEV_SERVER = process.env.ALLOT_DEV_URL ?? "http://localhost:5173";
const GATE_PORT = Number(process.env.PLAID_TUNNEL_PORT ?? 8788);
const WEBHOOK_PATH = "/api/webhooks/plaid";
const MAX_BODY = 64 * 1024;

const gate = http.createServer((req, res) => {
  const path = (req.url ?? "").split("?")[0];
  if (req.method !== "POST" || path !== WEBHOOK_PATH) {
    res.writeHead(404, { "content-type": "text/plain" }).end("Not found\n");
    return;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  req.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size > MAX_BODY) req.destroy();
    else chunks.push(chunk);
  });
  const forward = async () => {
    const body = Buffer.concat(chunks);
    try {
      // Only what verification needs: the body, its type and Plaid's signature.
      const headers: Record<string, string> = { "content-type": req.headers["content-type"] ?? "application/json" };
      const signature = req.headers["plaid-verification"];
      if (typeof signature === "string") headers["plaid-verification"] = signature;
      const answer = await fetch(`${DEV_SERVER}${WEBHOOK_PATH}`, { method: "POST", headers, body });
      const text = await answer.text();
      console.log(`${new Date().toISOString()} webhook → ${answer.status} ${text.slice(0, 200)}`);
      res.writeHead(answer.status, { "content-type": answer.headers.get("content-type") ?? "text/plain" }).end(text);
    } catch (err) {
      console.error(
        `${new Date().toISOString()} webhook → dev server unreachable: ${err instanceof Error ? err.message : String(err)}`,
      );
      res.writeHead(502, { "content-type": "text/plain" }).end("Dev server unreachable\n");
    }
  };
  req.on("end", () => void forward());
});

gate.listen(GATE_PORT, "127.0.0.1", () => {
  console.log(`Gate on http://127.0.0.1:${GATE_PORT}: only POST ${WEBHOOK_PATH} goes on to ${DEV_SERVER}.`);
  const tunnel = spawn("cloudflared", ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${GATE_PORT}`], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  tunnel.on("error", (err) => {
    console.error(`cloudflared didn't start (${err.message}). Install it with: brew install cloudflared`);
    process.exit(1);
  });
  const watch = (stream: Readable) =>
    stream.on("data", (data: Buffer) => {
      const found = String(data).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (found)
        console.log(
          `\nTunnel open: ${found[0]}\nPass it as webhookBase to POST /api/dev/plaid/link. Ctrl-C closes it.\n`,
        );
    });
  watch(tunnel.stdout);
  watch(tunnel.stderr);
  const stop = () => {
    tunnel.kill();
    gate.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  tunnel.on("exit", (code) => {
    console.log(`cloudflared stopped (${code}).`);
    gate.close();
    process.exit(code ?? 0);
  });
});
