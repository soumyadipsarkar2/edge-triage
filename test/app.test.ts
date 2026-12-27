import type { Miniflare } from "miniflare";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startApp, type World } from "./harness";

const ok = { status: 200, headers: { server: "cloudflare", "cf-ray": "abc-DFW" } };
const world: World = {
  requests: [],
  dns: {
    "healthy.example": { a: ["203.0.113.5"] },
    "down.example": { a: ["203.0.113.6"] },
    "model-down.example": { a: ["203.0.113.7"] },
    "private.example": { a: ["10.0.0.5"] },
    "sneaky.example": { a: ["203.0.113.8"] },
    "inside.example": { a: ["192.168.1.1"] },
    "loop.example": { a: ["203.0.113.9"] },
  },
  sites: {
    "healthy.example": (url) => (url.pathname === "/" ? { status: 301, headers: { location: "/home" } } : ok),
    "down.example": () => ({ status: 522, headers: { server: "cloudflare" } }),
    "model-down.example": () => ({ status: 503 }),
    "sneaky.example": () => ({ status: 302, headers: { location: "https://inside.example/admin" } }),
    "loop.example": () => ({ status: 302, headers: { location: "https://loop.example/" } }),
  },
};

let app: Miniflare;
beforeAll(async () => { app = await startApp(world); });
afterAll(() => app?.dispose());

const post = (path: string, body: unknown) =>
  app.dispatchFetch(`http://app/api/cases${path}`, { method: "POST", body: JSON.stringify(body) });

async function finished(caseId: string, runs = 1): Promise<any> {
  for (let i = 0; i < 150; i++) {
    const state: any = await (await app.dispatchFetch(`http://app/api/cases/${caseId}`)).json();
    if (state.runs.length === runs && state.runs.at(-1).status !== "running") return state;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("The run did not finish");
}

async function check(host: string) {
  const res = await post("", { host, symptom: "slow" });
  expect(res.status).toBe(202);
  const { caseId } = (await res.json()) as { caseId: string };
  return { caseId, state: await finished(caseId) };
}

const titles = (state: any) => state.runs.at(-1).evidence.findings.map((f: any) => f.title);

test("checks a healthy site, then remembers the chat", async () => {
  const { caseId, state } = await check("https://Healthy.example/some/path");
  expect(state.host).toBe("healthy.example");
  expect(titles(state)).toEqual(expect.arrayContaining(["DNS resolves", "Served through Cloudflare", "Page loads (200)"]));
  expect(state.runs[0].evidence.http.hops.map((h: any) => h.status)).toEqual([301, 200]);
  expect(state.runs[0].evidence.timings).toHaveLength(3);
  expect(state.messages.map((m: any) => m.content)).toEqual(["Summary for healthy.example."]);

  expect(await (await post(`/${caseId}/chat`, { message: "Is it up? é" })).text()).toBe("You asked: Is it up? é (2 messages seen)");
  // The second question sees the summary, the first question and its answer.
  expect(await (await post(`/${caseId}/chat`, { message: "Sure?" })).text()).toBe("You asked: Sure? (4 messages seen)");
  await expect.poll(async () => (await finished(caseId)).messages.length).toBe(5);

  // A new check in the same case is compared with the earlier one.
  expect((await post(`/${caseId}/runs`, {})).status).toBe(202);
  expect((await finished(caseId, 2)).messages.at(-1).content).toContain("Compared with the previous check");
});

test("explains Cloudflare's own errors", async () => {
  expect(titles((await check("down.example")).state)).toContain("Error 522");
});

test("reports a name that does not exist without sending a web request", async () => {
  const { state } = await check("missing.example");
  expect(titles(state)).toEqual(["The name does not exist"]);
  expect(world.requests.some((u) => new URL(u).hostname === "missing.example")).toBe(false);
});

test("never connects to private addresses, even through a redirect", async () => {
  expect(titles((await check("private.example")).state)).toContain("DNS points to a private address");
  const { state } = await check("sneaky.example");
  expect(state.runs[0].evidence.http.error).toContain("private network");
  const contacted = world.requests.map((u) => new URL(u).hostname);
  expect(contacted).not.toContain("private.example");
  expect(contacted).not.toContain("inside.example");
});

test("stops at a redirect loop", async () => {
  expect((await check("loop.example")).state.runs[0].evidence.http.error).toBe("Redirect loop");
});

test("still gives an answer when the model is down", async () => {
  const { caseId, state } = await check("model-down.example");
  expect(state.runs[0].status).toBe("done");
  expect(state.messages[0].content).toContain("The AI model did not answer");
  expect(state.messages[0].content).toContain("Server error 503");
  expect((await post(`/${caseId}/chat`, { message: "why?" })).status).toBe(502);
  expect((await finished(caseId)).messages).toHaveLength(1); // the unanswered question is not kept
}, 30_000);

test("rejects bad input and unknown cases", async () => {
  for (const host of ["", "localhost", "127.0.0.1", "http://0x7f.1", "[::1]", "a.internal", "ftp://example.com", "example.com:8080", "https://u:p@example.com"]) {
    expect((await post("", { host })).status, host).toBe(400);
  }
  const unknown = crypto.randomUUID();
  expect((await app.dispatchFetch(`http://app/api/cases/${unknown}`)).status).toBe(404);
  expect((await post(`/${unknown}/chat`, { message: "hi" })).status).toBe(404);
  expect((await post(`/${unknown}/runs`, {})).status).toBe(404);
  expect((await post("/not-a-uuid/chat", { message: "hi" })).status).toBe(404);
});

test("does not run two checks of one case at once", async () => {
  const { caseId } = (await (await post("", { host: "healthy.example" })).json()) as { caseId: string };
  expect((await post(`/${caseId}/runs`, {})).status).toBe(409);
  await finished(caseId);
});
