import { build } from "esbuild";
import { Miniflare, Response as MfResponse, convertV4MiniflareOptions } from "miniflare";

/**
 * Runs the real Worker, Workflow and Durable Object in the local Workers
 * runtime. Only the outside world is fake: DNS, the target sites and the model.
 */
export type Site = (url: URL, count: number) => { status: number; headers?: Record<string, string>; delay?: number };

export interface World {
  dns: Record<string, { status?: number; a?: string[]; aaaa?: string[] }>;
  sites: Record<string, Site>;
  requests: string[];
}

const FAKE_AI = `
import { WorkerEntrypoint } from "cloudflare:workers";
export default class extends WorkerEntrypoint {
  async run(model, input) {
    const system = input.messages[0].content;
    if (system.includes("model-down.example")) throw new Error("model unavailable");
    const turns = input.messages.length - 1;
    const last = input.messages.at(-1).content;
    if (!input.stream) return { response: "Summary for " + system.match(/Host: (\\S+)/)[1] + (system.includes("Previous check (") ? ". Compared with the previous check." : ".") };
    const events = ["You asked: ", last, " (" + turns + " messages seen)"].map((t) => "data: " + JSON.stringify({ response: t }) + "\\n\\n").join("") + "data: [DONE]\\n\\n";
    const bytes = new TextEncoder().encode(events);
    return new ReadableStream({ start(c) { for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7)); c.close(); }, type: "bytes" });
  }
}`;

export async function startApp(world: World, extra: Record<string, unknown> = {}) {
  const bundle = await build({ entryPoints: ["src/index.ts"], bundle: true, format: "esm", target: "es2022", external: ["cloudflare:workers"], write: false });
  const counts = new Map<string, number>();

  const outbound = async (request: Request) => {
    const url = new URL(request.url);
    world.requests.push(url.href);
    if (url.hostname === "cloudflare-dns.com") {
      const type = url.searchParams.get("type");
      const entry = world.dns[url.searchParams.get("name")!];
      if (!entry) return MfResponse.json({ Status: 3 });
      const rows = type === "A" ? entry.a : type === "AAAA" ? entry.aaaa : ["ns1.example.net."];
      const code = type === "A" ? 1 : type === "AAAA" ? 28 : 2;
      return MfResponse.json({ Status: entry.status ?? 0, Answer: (rows ?? []).map((data) => ({ type: code, data })) });
    }
    const site = world.sites[url.hostname];
    if (!site) throw new Error(`Unexpected request to ${url.href}`);
    const count = (counts.get(url.href) ?? 0) + 1;
    counts.set(url.href, count);
    const { status, headers, delay } = site(url, count);
    if (delay) await new Promise((r) => setTimeout(r, delay));
    return new MfResponse(null, { status, headers });
  };

  return new Miniflare(convertV4MiniflareOptions({
    ...extra,
    workers: [
      {
        name: "app",
        modules: [{ type: "ESModule", path: "index.js", contents: bundle.outputFiles[0]!.text }],
        compatibilityDate: "2026-12-01",
        durableObjects: { CASES: { className: "CaseRoom", useSQLite: true } },
        workflows: { TRIAGE: { name: "edge-triage", className: "TriageWorkflow" } },
        serviceBindings: { AI: "fake-ai" },
        outboundService: outbound as never,
      },
      { name: "fake-ai", modules: [{ type: "ESModule", path: "ai.js", contents: FAKE_AI }], compatibilityDate: "2026-12-01" },
    ],
  } as never));
}
