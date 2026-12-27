import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { analyze } from "./findings";
import { buildSystemPrompt, complete, fallbackSummary } from "./llm";
import { lookupAll, pointsToPrivateAddress, probeHttp, sampleTimings } from "./probes";
import type { Env, Evidence, HttpProbe, TriageParams } from "./types";

/**
 * Runs one check of a site. Each step is saved when it finishes, so a crash or
 * a slow model does not repeat the work that is already done.
 */
export class TriageWorkflow extends WorkflowEntrypoint<Env, TriageParams> {
  async run(event: Readonly<WorkflowEvent<TriageParams>>, step: WorkflowStep) {
    const { caseId, runId, host } = event.payload;
    const room = this.env.CASES.get(this.env.CASES.idFromName(caseId));

    try {
      const dns = await step.do("look up DNS", async () => {
        await room.setStep(runId, "Looking up DNS");
        return lookupAll(host);
      });

      const canConnect = dns.some((d) => d.type !== "NS" && d.records.length > 0) && !pointsToPrivateAddress(dns);
      // When DNS itself could not be checked, still try the site.
      const dnsUnknown = dns.every((d) => d.status === -1);

      const http = await step.do("request the site", async (): Promise<HttpProbe> => {
        if (!canConnect && !dnsUnknown) return { hops: [] };
        await room.setStep(runId, "Requesting the site");
        return probeHttp(host);
      });

      const timings = await step.do("measure response times", async () => {
        const last = http.hops.at(-1);
        if (!last || http.error) return [];
        await room.setStep(runId, "Measuring response times");
        return sampleTimings(last.url);
      });

      const evidence: Evidence = { dns, http, timings, findings: analyze(dns, http, timings) };
      await step.do("save the evidence", async () => {
        await room.saveEvidence(runId, evidence);
        await room.setStep(runId, "Writing the summary");
      });

      let summary: string;
      try {
        summary = await step.do(
          "explain the evidence",
          { retries: { limit: 2, delay: "2 seconds", backoff: "exponential" }, timeout: "1 minute" },
          async () => {
            const state = await room.getState();
            if (!state) throw new Error("The case is missing");
            return complete(this.env.AI, [
              { role: "system", content: buildSystemPrompt(state) },
              {
                role: "user",
                content:
                  "Summarize the latest check. Say whether the site looks healthy, then the most likely cause of the symptom if the evidence supports one, then the next step. If there is a previous check, say what changed.",
              },
            ]);
          },
        );
      } catch {
        summary = fallbackSummary(host, evidence);
      }

      await step.do("finish", async () => {
        await room.finishRun(runId, summary);
      });
    } catch (err) {
      await step.do("record the failure", async () => {
        await room.failRun(runId);
      });
      throw err;
    }
  }
}
