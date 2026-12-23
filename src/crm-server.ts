// MCP server exposing the CRM as tools the agent can act with.
// stdout is the protocol channel: never console.log here.
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';
import { db, now, localDate, normalizeDomain, log, checkDraft, MAX_WORDS } from './crm.js';

type Row = Record<string, unknown>;
const json = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] });
const fail = (msg: string) => ({ content: [{ type: 'text' as const, text: msg }], isError: true });
const getLead = (id: number) => db.prepare('SELECT * FROM leads WHERE id=?').get(id) as Row | undefined;

function createServer() {
  const server = new McpServer({ name: 'crm', version: '1.0.0' });

  server.registerTool(
    'crm_check_duplicate',
    {
      title: 'Check for existing lead',
      description: 'Check whether a company is already in the CRM, by domain. Always call this before researching a company.',
      inputSchema: z.object({ domain: z.string().describe('Company website or domain, e.g. acme.com') }),
      annotations: { readOnlyHint: true },
    },
    async ({ domain }) => {
      const d = normalizeDomain(domain);
      const row = db.prepare('SELECT id, company, status, fit_score FROM leads WHERE domain=?').get(d);
      return json(row ? { exists: true, ...row } : { exists: false, domain: d });
    },
  );

  server.registerTool(
    'crm_add_lead',
    {
      title: 'Add lead',
      description: 'Create a new lead for a company that looks like a match. Returns the lead_id.',
      inputSchema: z.object({
        company: z.string().min(1),
        domain: z.string().min(3),
        summary: z.string().min(10).describe('One or two sentences: what the company does'),
        source_url: z.string().describe('Where you found them'),
      }),
      annotations: { readOnlyHint: false, idempotentHint: false },
    },
    async ({ company, domain, summary, source_url }) => {
      const d = normalizeDomain(domain);
      const dup = db.prepare('SELECT id FROM leads WHERE domain=?').get(d) as Row | undefined;
      if (dup) return fail(`Already in CRM as lead ${dup.id}. Skip it.`);
      const r = db
        .prepare('INSERT INTO leads (company,domain,website,summary,source_url,created,updated) VALUES (?,?,?,?,?,?,?)')
        .run(company, d, `https://${d}`, summary, source_url, now(), now());
      const id = Number(r.lastInsertRowid);
      log(id, 'added', `Found via ${source_url}`);
      return json({ lead_id: id, company, domain: d });
    },
  );

  server.registerTool(
    'crm_record_research',
    {
      title: 'Record research + score',
      description:
        'Save research findings for a lead: evidence signals (each with its source), a contact if found, and a 0-100 fit score with reasons. Set disqualify=true if the company is clearly not a fit.',
      inputSchema: z.object({
        lead_id: z.number().int(),
        signals: z.array(z.string()).min(1).describe('Evidence, e.g. "Public REST API docs at docs.acme.com/api"'),
        fit_score: z.number().int().min(0).max(100),
        fit_reasons: z.string().min(10),
        contact_name: z.string().optional(),
        contact_role: z.string().optional(),
        contact_url: z.string().optional().describe('Public profile or team page URL. Never guess emails.'),
        disqualify: z.boolean().default(false),
      }),
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (a) => {
      if (!getLead(a.lead_id)) return fail(`No lead ${a.lead_id}.`);
      const status = a.disqualify ? 'disqualified' : 'researched';
      db.prepare(
        `UPDATE leads SET signals=?, fit_score=?, fit_reasons=?, contact_name=?, contact_role=?, contact_url=?, status=?, updated=? WHERE id=?`,
      ).run(JSON.stringify(a.signals), a.fit_score, a.fit_reasons, a.contact_name ?? null, a.contact_role ?? null,
        a.contact_url ?? null, status, now(), a.lead_id);
      log(a.lead_id, 'researched', `score ${a.fit_score}${a.disqualify ? ' (disqualified)' : ''}`);
      return json({ lead_id: a.lead_id, status, fit_score: a.fit_score });
    },
  );

  server.registerTool(
    'crm_save_draft',
    {
      title: 'Save outreach draft',
      description: `Save a personalized first-touch message for human review. The CRM rejects drafts that hedge, use stale AI buzzwords, are too long (email ${MAX_WORDS.email} / linkedin ${MAX_WORDS.linkedin} / x ${MAX_WORDS.x} words), or don't end with a clear question. If rejected, rewrite and call again. Nothing is ever sent automatically.`,
      inputSchema: z.object({
        lead_id: z.number().int(),
        channel: z.enum(['email', 'linkedin', 'x']),
        subject: z.string().max(80).optional(),
        body: z.string().min(40),
      }),
      annotations: { readOnlyHint: false, idempotentHint: false },
    },
    async ({ lead_id, channel, subject, body }) => {
      const lead = getLead(lead_id);
      if (!lead) return fail(`No lead ${lead_id}.`);
      if (lead.status === 'disqualified') return fail('Lead is disqualified. Do not draft.');
      const problems = checkDraft(channel, body);
      if (problems.length) {
        log(lead_id, 'draft_rejected', problems.join('; '));
        return fail(`Draft rejected by guardrails: ${problems.join('; ')}. Rewrite and try again.`);
      }
      const r = db.prepare('INSERT INTO drafts (lead_id,channel,subject,body,created) VALUES (?,?,?,?,?)')
        .run(lead_id, channel, subject ?? null, body, now());
      db.prepare(`UPDATE leads SET status='drafted', updated=? WHERE id=?`).run(now(), lead_id);
      log(lead_id, 'drafted', `${channel} draft #${r.lastInsertRowid}`);
      return json({ draft_id: Number(r.lastInsertRowid), status: 'pending human approval' });
    },
  );

  server.registerTool(
    'crm_schedule_followup',
    {
      title: 'Schedule follow-up',
      description: 'Set the next follow-up date for a lead, with a note on what to do then.',
      inputSchema: z.object({ lead_id: z.number().int(), in_days: z.number().int().min(1).max(60), note: z.string().min(5) }),
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ lead_id, in_days, note }) => {
      if (!getLead(lead_id)) return fail(`No lead ${lead_id}.`);
      const d = new Date();
      d.setDate(d.getDate() + in_days);
      db.prepare('UPDATE leads SET follow_up_date=?, updated=? WHERE id=?').run(localDate(d), now(), lead_id);
      log(lead_id, 'follow_up', `${localDate(d)}: ${note}`);
      return json({ lead_id, follow_up_date: localDate(d) });
    },
  );

  server.registerTool(
    'crm_list_leads',
    {
      title: 'List leads',
      description: 'List leads, optionally filtered by status and minimum fit score. Highest score first.',
      inputSchema: z.object({
        status: z.enum(['new', 'researched', 'drafted', 'approved', 'sent', 'replied', 'won', 'lost', 'disqualified']).optional(),
        min_score: z.number().int().min(0).max(100).default(0),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ status, min_score }) => {
      const rows = db
        .prepare(
          `SELECT id, company, domain, status, fit_score, follow_up_date FROM leads
           WHERE (? IS NULL OR status=?) AND COALESCE(fit_score,0) >= ? ORDER BY fit_score DESC NULLS LAST, id`,
        )
        .all(status ?? null, status ?? null, min_score);
      return json(rows);
    },
  );

  return server;
}

const handle = serveStdio(createServer);
process.on('SIGINT', () => void handle.close());
process.on('SIGTERM', () => void handle.close());
