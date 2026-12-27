# Prompt history

Tool: Claude (Claude Opus 5.6) in the Claude app, on December 27, 2026.

Claude chose the idea and wrote the first version of the code, the tests and the README from the prompts below. The prompts are copied exactly as they were sent.

## Prompt 1

> Complete this

Sent with a screenshot of the assignment on the application form. The text in the screenshot:

> We plan to fast track candidates who complete an assignment to build a type of AI-powered application on Cloudflare. An AI-powered application should include the following components:
>
> - LLM (recommend using Llama 3.3 on Workers AI), or an external LLM of your choice
> - Workflow / coordination (recommend using Workflows, Workers or Durable Objects)
> - User input via chat or voice (recommend using Pages or Realtime)
> - Memory or state
>
> Find additional documentation here.
> Note: AI-assisted coding is encouraged, but you have to submit prompt history.

## Prompt 2

> https://agents.cloudflare.com/

## Prompt 3

> Now u can upload here
> https://github.com/soumyadipsarkar2/edge-triage

Claude then uploaded the files to this repository.

## Context

The same chat had already been used to prepare the application for the Systems Reliability Engineer, Edge role. That is why Claude chose a tool for finding out why a website is slow or down.

## The app's own prompt

The instructions that the app gives to Llama are in `src/llm.ts`.
