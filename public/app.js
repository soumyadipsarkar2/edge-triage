const $ = (id) => document.getElementById(id);
const LEVELS = { critical: "Problem", warning: "Warning", info: "Note", ok: "OK" };
const DNS_CODES = { "-1": "lookup failed", 0: "no records", 2: "SERVFAIL", 3: "NXDOMAIN" };

let caseId = null;
let running = false;
let sending = false;

async function api(path, body) {
  const options = body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
  let res;
  try {
    res = await fetch(`/api/cases${path}`, options);
  } catch {
    throw new Error("The connection dropped. Please try again.");
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw Object.assign(new Error(data.error ?? "Something went wrong. Please try again."), { status: res.status });
  }
  return res;
}

// Text from sites and from the model always goes in as text, never as HTML.
function node(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function renderFindings(evidence) {
  $("findings").replaceChildren(...(evidence?.findings ?? []).map((f) => {
    const li = node("li", f.severity);
    li.append(node("span", "level", LEVELS[f.severity]), node("strong", "", f.title), node("p", "", f.detail));
    return li;
  }));
  $("raw").hidden = !evidence;
  if (!evidence) return;
  const lines = [
    ...evidence.dns.map((d) => `${d.type}  ${d.records.join(", ") || DNS_CODES[d.status] || `code ${d.status}`}`),
    ...evidence.http.hops.map((h) => `${h.status}  ${h.url}  ${h.ms} ms`),
  ];
  if (evidence.timings.length) lines.push(`Repeat requests  ${evidence.timings.map((t) => `${t} ms`).join(", ")}`);
  $("raw-body").replaceChildren(...lines.map((l) => node("div", "", l)));
}

function renderMessages(messages) {
  const box = $("messages");
  box.replaceChildren(...messages.map((m) => node("p", `message ${m.role}`, m.content)));
  box.scrollTop = box.scrollHeight;
}

function setControls() {
  $("recheck").hidden = !caseId;
  $("recheck").disabled = running || sending;
  $("send").disabled = running || sending;
}

function render(state) {
  const run = state.runs.at(-1);
  running = run?.status === "running";
  $("start").hidden = true;
  $("case").hidden = false;
  document.title = `${state.host} | Edge Triage`;
  $("case-host").textContent = state.host;
  $("case-symptom").textContent = state.symptom;
  $("case-symptom").hidden = !state.symptom;
  const time = run ? new Date(run.startedAt).toLocaleTimeString() : "";
  $("status").textContent = running ? `${run.step}…`
    : run?.status === "failed" ? "The check did not finish. Use Check again to retry."
    : `Check ${state.runs.length}, run at ${time}`;
  renderFindings(run?.evidence);
  if (!sending) renderMessages(state.messages);
  setControls();
}

async function follow() {
  const id = caseId;
  let failures = 0;
  while (id === caseId) {
    try {
      render(await (await api(`/${id}`)).json());
      failures = 0;
      if (!running) return;
    } catch (err) {
      if (err.status === 404) {
        caseId = null;
        history.replaceState(null, "", "/");
        $("case").hidden = true;
        $("start").hidden = false;
        $("start-error").textContent = "That case was not found. Start a new one.";
        setControls();
        return;
      }
      if (++failures >= 5) {
        $("status").textContent = "Lost contact with the server. Reload the page to try again.";
        return;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

$("start-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("start-error").textContent = "";
  $("start-button").disabled = true;
  try {
    const res = await api("", { host: $("host").value, symptom: $("symptom").value });
    ({ caseId } = await res.json());
    history.pushState(null, "", `#${caseId}`);
    await follow();
  } catch (err) {
    $("start-error").textContent = err.message;
  } finally {
    $("start-button").disabled = false;
  }
});

$("recheck").addEventListener("click", async () => {
  $("chat-error").textContent = "";
  $("recheck").disabled = true;
  try {
    await api(`/${caseId}/runs`, {});
  } catch (err) {
    $("chat-error").textContent = err.message;
  }
  await follow();
});

$("chat-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const question = $("question").value.trim();
  if (!question || running || sending) return;
  sending = true;
  setControls();
  $("chat-error").textContent = "";
  $("question").value = "";

  const box = $("messages");
  const mine = node("p", "message user", question);
  const reply = node("p", "message assistant", "Thinking…");
  box.append(mine, reply);
  box.scrollTop = box.scrollHeight;

  let answer = "";
  try {
    const res = await api(`/${caseId}/chat`, { message: question });
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      answer += part.value;
      reply.textContent = answer;
      box.scrollTop = box.scrollHeight;
    }
    if (!answer.trim()) throw new Error("The AI model sent an empty answer. Please try again.");
  } catch (err) {
    if (!answer) {
      mine.remove();
      reply.remove();
      $("question").value = question;
    }
    $("chat-error").textContent = answer ? "The answer was cut off." : err.message;
  } finally {
    sending = false;
    setControls();
    $("question").focus();
  }
});

function openFromUrl() {
  const id = location.hash.slice(1);
  if (id === (caseId ?? "")) return;
  if (!id) return location.reload();
  caseId = id;
  follow();
}
addEventListener("hashchange", openFromUrl);
addEventListener("popstate", openFromUrl);
openFromUrl();
