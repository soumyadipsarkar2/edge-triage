import { DurableObject } from "cloudflare:workers";
import type { CaseState, ChatMessage, Env, Evidence, Run, RunStatus } from "./types";

const MAX_USER_MESSAGES = 50;
const MAX_RUNS = 20;
/** A run older than this is treated as dead, so a lost Workflow cannot block a case forever. */
const STALE_RUN_MS = 10 * 60 * 1000;

type RunRow = { id: string; started_at: number; status: RunStatus; step: string; evidence: string | null };

export type StartResult = { ok: true; host: string; symptom: string } | { ok: false; reason: "missing" | "busy" | "limit" };
export type AskResult = { ok: true; state: CaseState } | { ok: false; reason: "missing" | "limit" };

/** One object per case. It holds the memory: the host, every check and the whole chat. */
export class CaseRoom extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS details (id INTEGER PRIMARY KEY CHECK (id = 1), host TEXT NOT NULL, symptom TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, status TEXT NOT NULL, step TEXT NOT NULL, evidence TEXT);
      CREATE TABLE IF NOT EXISTS messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, role TEXT NOT NULL, content TEXT NOT NULL, at INTEGER NOT NULL);
    `);
  }

  private details() {
    return this.sql.exec<{ host: string; symptom: string }>("SELECT host, symptom FROM details").toArray()[0];
  }

  create(host: string, symptom: string): void {
    this.sql.exec("INSERT OR IGNORE INTO details (id, host, symptom) VALUES (1, ?, ?)", host, symptom);
  }

  startRun(runId: string): StartResult {
    const details = this.details();
    if (!details) return { ok: false, reason: "missing" };
    const now = Date.now();
    const runs = this.sql.exec<{ status: RunStatus; started_at: number }>("SELECT status, started_at FROM runs").toArray();
    if (runs.some((r) => r.status === "running" && now - r.started_at < STALE_RUN_MS)) return { ok: false, reason: "busy" };
    if (runs.length >= MAX_RUNS) return { ok: false, reason: "limit" };
    this.sql.exec("UPDATE runs SET status = 'failed' WHERE status = 'running'");
    this.sql.exec("INSERT INTO runs (id, started_at, status, step) VALUES (?, ?, 'running', 'Starting')", runId, now);
    return { ok: true, ...details };
  }

  setStep(runId: string, step: string): void {
    this.sql.exec("UPDATE runs SET step = ? WHERE id = ? AND status = 'running'", step, runId);
  }

  /** Saves the evidence first, so the page can show it while the model is still writing. */
  saveEvidence(runId: string, evidence: Evidence): void {
    this.sql.exec("UPDATE runs SET evidence = ? WHERE id = ?", JSON.stringify(evidence), runId);
  }

  /** Safe to call twice, because a Workflow step can run again after a failure. */
  finishRun(runId: string, summary: string): void {
    this.sql.exec("UPDATE runs SET status = 'done', step = 'Done' WHERE id = ?", runId);
    this.addMessage(`run-${runId}`, "assistant", summary);
  }

  failRun(runId: string): void {
    this.sql.exec("UPDATE runs SET status = 'failed', step = 'Failed' WHERE id = ?", runId);
  }

  addMessage(id: string, role: ChatMessage["role"], content: string): void {
    this.sql.exec("INSERT OR IGNORE INTO messages (id, role, content, at) VALUES (?, ?, ?, ?)", id, role, content, Date.now());
  }

  /** Drops a question that got no answer, so that asking again does not store it twice. */
  removeMessage(id: string): void {
    this.sql.exec("DELETE FROM messages WHERE id = ?", id);
  }

  ask(id: string, question: string): AskResult {
    if (!this.details()) return { ok: false, reason: "missing" };
    const { n } = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE role = 'user'").one();
    if (n >= MAX_USER_MESSAGES) return { ok: false, reason: "limit" };
    this.addMessage(id, "user", question);
    return { ok: true, state: this.getState()! };
  }

  getState(): CaseState | null {
    const details = this.details();
    if (!details) return null;
    const runs = this.sql.exec<RunRow>("SELECT * FROM runs ORDER BY started_at, rowid").toArray().map((r): Run => ({
      id: r.id,
      startedAt: r.started_at,
      status: r.status,
      step: r.step,
      evidence: r.evidence ? (JSON.parse(r.evidence) as Evidence) : null,
    }));
    const messages = this.sql
      .exec<{ id: string; role: ChatMessage["role"]; content: string; at: number }>("SELECT id, role, content, at FROM messages ORDER BY seq")
      .toArray();
    return { ...details, runs, messages };
  }
}
