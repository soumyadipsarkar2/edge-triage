# Edge Triage

Type in a website that is slow or down. Edge Triage checks its DNS, redirects, status codes and response times from Cloudflare's network. An LLM then explains the results, and you can keep asking questions about the case.

## How it meets the assignment

| Part | What is used | Where |
| --- | --- | --- |
| LLM | Llama 3.3 70B on Workers AI | `src/llm.ts` |
| Workflow | A Cloudflare Workflow with saved steps and retries | `src/workflow.ts` |
| User input | A chat page served by the Worker, with streamed answers | `public/`, `src/index.ts` |
| Memory | One Durable Object with SQLite per case | `src/case-room.ts` |

## Run it

You need Node.js 22 and a Cloudflare account.

```sh
npm install
npx wrangler login
npm run dev
```

Workers AI has no local version, so `npm run dev` calls the real model on your account and uses its quota.

To deploy:

```sh
npm run deploy
```

To test:

```sh
npm run typecheck
npm test
```

The tests run the Worker, the Workflow and the Durable Object in the local Workers runtime. DNS answers, target sites and the model are replaced with fakes, so the tests need no account.

## How it works

1. The browser sends a hostname. The Worker checks it, creates a case and starts a Workflow.
2. The Workflow looks up A, AAAA and NS records on 1.1.1.1, requests the site, follows redirects one at a time, and times three more requests.
3. Plain rules in `src/findings.ts` turn the results into findings. For example, a 522 from Cloudflare means that the TCP connection to the origin timed out.
4. The model explains the findings, and the Durable Object saves everything.
5. Each question goes to the model with the last two checks and the latest 12 messages. "Check again" adds a new check that is compared with the one before.

## Design choices

- **Rules find problems and the model explains them.** A model can guess wrong about what a status code means. A rule cannot, and it is easy to test.
- **A Workflow runs the checks.** Each step is saved, so a failed model call is retried without checking the site again. If the model stays down, the case still ends with the findings.
- **One Durable Object per case.** All writes for a case go through one place, so two checks cannot run at once.
- **Hosts are checked before every request.** The app visits addresses that strangers type in. It refuses IP addresses, ports and internal names, and it does the same for each redirect. It also stops when DNS points to a private address.
- **Outside text is treated as data.** Only a short list of response headers reaches the model, and the page shows all text as text, never as HTML.
- **Limits on use.** Each visitor gets 20 requests a minute, and each case has a cap on checks and questions.

## Limits

- Checks run from one place in Cloudflare's network, so a problem in another region will not show.
- Workers cannot read certificate details, so TLS problems only show as failed connections or as errors 525 and 526.
- Response time means time to headers. The app does not load images or scripts or render the page.
- Anyone with a case link can read that case. The link holds a random ID, and there is no login.

## AI assistance

The code was written with AI. The prompt history is in [PROMPTS.md](PROMPTS.md).
