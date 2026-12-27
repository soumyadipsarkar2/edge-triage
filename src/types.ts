import type { CaseRoom } from "./case-room";

export interface Env {
  AI: Ai;
  CASES: DurableObjectNamespace<CaseRoom>;
  TRIAGE: Workflow<TriageParams>;
  LIMITER?: RateLimit;
}

export interface TriageParams {
  caseId: string;
  runId: string;
  host: string;
  symptom: string;
}

export interface DnsAnswer {
  type: "A" | "AAAA" | "NS";
  /** DNS response code: 0 = NOERROR, 2 = SERVFAIL, 3 = NXDOMAIN, -1 = lookup failed */
  status: number;
  records: string[];
}

export interface Hop {
  url: string;
  status: number;
  ms: number;
  headers: Record<string, string>;
}

export interface HttpProbe {
  hops: Hop[];
  /** Set when no usable response came back. */
  error?: string;
}

export type Severity = "critical" | "warning" | "info" | "ok";

export interface Finding {
  severity: Severity;
  title: string;
  detail: string;
}

export interface Evidence {
  dns: DnsAnswer[];
  http: HttpProbe;
  /** Response times of extra requests to the final URL, in milliseconds. */
  timings: number[];
  findings: Finding[];
}

export type RunStatus = "running" | "done" | "failed";

export interface Run {
  id: string;
  startedAt: number;
  status: RunStatus;
  step: string;
  evidence: Evidence | null;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  at: number;
}

export interface CaseState {
  host: string;
  symptom: string;
  runs: Run[];
  messages: ChatMessage[];
}
