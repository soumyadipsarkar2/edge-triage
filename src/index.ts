import { parseHost } from "./host";
import { buildChatPrompt, streamText } from "./llm";
import type { Env } from "./types";

export { CaseRoom } from "./case-room";
export { TriageWorkflow } from "./workflow";

const MAX_SYMPTOM = 500;
const MAX_QUESTION = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const fail = (status: number, error: string) => Response.json({ error }, { status });

const LIMIT_MESSAGE = "This case has reached its limit. Start a new one to keep going.";

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const roomFor = (env: Env, caseId: string) => env.CASES.get(env.CASES.idFromName(caseId));

async function startRun(env: Env, caseId: string): Promise<Response> {
  const room = roomFor(env, caseId);
  const runId = crypto.randomUUID();
  const started = await room.startRun(runId);
  if (!started.ok) {
    if (started.reason === "missing") return fail(404, "Case not found.");
    if (started.reason === "busy") return fail(409, "A check is already running.");
    return fail(429, LIMIT_MESSAGE);
  }
  try {
    await env.TRIAGE.create({ id: runId, params: { caseId, runId, host: started.host, symptom: started.symptom } });
  } catch {
    await room.failRun(runId);
    return fail(503, "The check could not start. Please try again.");
  }
  return Response.json({ caseId, runId }, { status: 202 });
}

async function createCase(request: Request, env: Env): Promise<Response> {
  const body = await readJson(request);
  const host = parseHost(typeof body.host === "string" ? body.host : "");
  if (!host) return fail(400, "Enter a public website name, such as example.com.");
  const symptom = typeof body.symptom === "string" ? body.symptom.trim().slice(0, MAX_SYMPTOM) : "";

  const caseId = crypto.randomUUID();
  await roomFor(env, caseId).create(host, symptom);
  return startRun(env, caseId);
}

async function chat(request: Request, env: Env, ctx: ExecutionContext, caseId: string): Promise<Response> {
  const body = await readJson(request);
  const question = typeof body.message === "string" ? body.message.trim() : "";
  if (!question) return fail(400, "Type a question first.");
  if (question.length > MAX_QUESTION) return fail(400, `Keep questions under ${MAX_QUESTION} characters.`);

  const room = roomFor(env, caseId);
  const questionId = crypto.randomUUID();
  const asked = await room.ask(questionId, question);
  if (!asked.ok) return asked.reason === "missing" ? fail(404, "Case not found.") : fail(429, LIMIT_MESSAGE);

  let stream: ReadableStream<Uint8Array>;
  try {
    stream = await streamText(env.AI, buildChatPrompt(asked.state));
  } catch {
    await room.removeMessage(questionId);
    return fail(502, "The AI model did not answer. Please try again.");
  }

  // One copy goes to the browser. The other is saved, even if the browser leaves early.
  const [toBrowser, toMemory] = stream.tee();
  ctx.waitUntil(
    new Response(toMemory).text().then(async (answer) => {
      if (answer.trim()) await room.addMessage(crypto.randomUUID(), "assistant", answer.trim());
    }),
  );
  return new Response(toBrowser, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const { pathname } = new URL(request.url);
    const match = pathname.match(/^\/api\/cases(?:\/([^/]+)(?:\/(chat|runs))?)?$/);
    if (!match) return fail(404, "Not found.");
    const [, caseId, action] = match;
    if (caseId && !UUID.test(caseId)) return fail(404, "Case not found.");

    if (request.method === "GET" && caseId && !action) {
      const state = await roomFor(env, caseId).getState();
      return state ? Response.json(state, { headers: { "cache-control": "no-store" } }) : fail(404, "Case not found.");
    }
    if (request.method !== "POST" || (caseId && !action)) return fail(405, "Method not allowed.");

    const visitor = request.headers.get("cf-connecting-ip") ?? "unknown";
    if (env.LIMITER && !(await env.LIMITER.limit({ key: visitor })).success) {
      return fail(429, "Too many requests. Wait a minute and try again.");
    }
    if (!caseId) return createCase(request, env);
    return action === "chat" ? chat(request, env, ctx, caseId) : startRun(env, caseId);
  },
} satisfies ExportedHandler<Env>;
