# Lead Agent: an AI SDR that researches, scores and drafts, then waits for your approval

**Give it an ideal customer profile. It searches the web, checks each company against real evidence, writes everything into the CRM, and drafts a personal first message with a guardrail check on it. Nothing goes out until a human approves it.**

This is a working demo of an **action-taking agent**: it doesn't just chat, it changes data in a business system. I use it to find my own clients. Its default profile targets software companies that would benefit from an MCP server.

```
🤖 Lead agent: finding 3 leads
🔎 WebSearch              B2B analytics SaaS public API developer docs 2026
🧹 crm_check_duplicate    acme-analytics.com
➕ crm_add_lead           Acme Analytics
🌐 WebFetch               https://docs.acme-analytics.com/api
📊 crm_record_research    lead 4 → score 84
✍️  crm_save_draft         4
   ↳ ⚠️  Draft rejected by guardrails: remove "just wanted"; too long: 131 words …
✍️  crm_save_draft         4          ← rewrote it, passed
📅 crm_schedule_followup  4
```

## How it works
```
 ICP ──► Claude (agent loop) ──► Web search / fetch    (research, evidence with sources)
                │
                └──► CRM MCP server ──► dedupe · add lead · score · save draft · follow-up
                          │
                          └── guardrails: no hedging, no stale AI buzzwords, length caps, must end with a question
 Human ──► npm run pipeline ──► approve / reject ──► copy and send
```

**Design choices a client would pay for:**
- **Human in the loop.** The agent can only *draft*. Approval and sending stay with a person.
- **Guardrails as code.** The CRM rejects weak drafts and returns the reasons. The agent fixes each one and resubmits, so quality is enforced by the system, not by hoping the prompt works.
- **Evidence or nothing.** Every signal records its source. Emails are never guessed, and disqualified leads can't be drafted.
- **Deduplication on normalized domains**, so the same company never gets contacted twice.
- **Swappable CRM.** The tools sit behind MCP, so moving from SQLite to HubSpot, Pipedrive, Attio or Google Sheets means changing one file (`src/crm.ts`). The agent doesn't change.

## Run it
Requires [Claude Code](https://code.claude.com), logged in.
```bash
npm install
npm run smoke                       # tests the CRM tools and guardrails (no AI calls)
npm run agent -- --count 3          # run the agent with the default profile
npm run agent -- --count 5 "Dental clinics in Austin with outdated booking websites"
npm run pipeline                    # review leads, evidence and drafts (also writes pipeline.md)
npm run approve -- <draft_id>       # approve, then prints the message ready to send
npm run reject -- <draft_id>
npm run sent -- <draft_id>          # after you send it
npm run reset                       # wipe the CRM
```

**What it runs on:** the agent runs headless on Claude Code (`claude -p`), which is fine for personal use on a Claude subscription. For a client deployment, the same prompt and MCP tools move onto the Claude API with an API key (Claude Agent SDK or Managed Agents), so it can run on a schedule on their infrastructure.

## Files
| File | What |
|---|---|
| `agent/PROMPT.md` | The agent's job: workflow, scoring rubric, outreach rules |
| `src/crm-server.ts` | CRM tools exposed over MCP (spec 2026-07-28, TypeScript SDK v2) |
| `src/crm.ts` | Storage + draft guardrails |
| `src/run.ts` | Headless runner with a live activity feed |
| `src/pipeline.ts` | Human review: pipeline view, approve/reject/sent |
| `scripts/smoke.ts` | End-to-end tests for the tools and guardrails |
