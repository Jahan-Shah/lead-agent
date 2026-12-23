// Tests the CRM MCP server end to end over stdio, on a throwaway database. No AI calls, free to run.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dbPath = join(mkdtempSync(join(tmpdir(), 'crm-smoke-')), 'crm.db');
const srv = spawn(resolve(root, 'node_modules/.bin/tsx'), [resolve(root, 'src/crm-server.ts')], {
  env: { ...process.env, CRM_DB: dbPath },
  stdio: ['pipe', 'pipe', 'ignore'],
});
const pending = new Map<number, (v: any) => void>();
createInterface({ input: srv.stdout! }).on('line', (l) => {
  const m = JSON.parse(l);
  pending.get(m.id)?.(m);
});
let id = 0;
const rpc = (method: string, params: object = {}) =>
  new Promise<any>((res) => {
    pending.set(++id, res);
    srv.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
const call = async (name: string, args: object) => (await rpc('tools/call', { name, arguments: args })).result;
const data = (r: any) => JSON.parse(r.content[0].text);

let failures = 0;
const check = (label: string, ok: boolean, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? '  ' + extra : ''}`);
  if (!ok) failures++;
};

const tools = (await rpc('tools/list')).result.tools.map((t: any) => t.name);
check('6 CRM tools exposed', tools.length === 6, tools.join(', '));

check('new domain is not a duplicate', data(await call('crm_check_duplicate', { domain: 'https://www.example-saas.com/pricing' })).exists === false);
const added = data(await call('crm_add_lead', { company: 'Example SaaS', domain: 'www.example-saas.com', summary: 'Analytics for Shopify stores.', source_url: 'https://example.org/list' }));
check('crm_add_lead creates lead', added.lead_id === 1 && added.domain === 'example-saas.com');
check('duplicate detected by normalized domain', data(await call('crm_check_duplicate', { domain: 'EXAMPLE-SAAS.com' })).exists === true);
check('crm_add_lead refuses duplicates', (await call('crm_add_lead', { company: 'Dup', domain: 'example-saas.com', summary: 'Duplicate entry here.', source_url: 'x' })).isError === true);

const res = data(await call('crm_record_research', { lead_id: 1, signals: ['Public REST API at docs.example-saas.com (docs page)'], fit_score: 82, fit_reasons: 'Public API, no MCP server, 40 staff.', contact_name: 'Jane Doe', contact_role: 'CTO', contact_url: 'https://example-saas.com/team' }));
check('crm_record_research scores lead', res.status === 'researched' && res.fit_score === 82);

const hedgy = await call('crm_save_draft', { lead_id: 1, channel: 'email', body: 'Hi Jane, I just wanted to reach out because I think we could leverage AI with a cutting-edge solution. Let me know.' });
check('guardrails reject hedging/buzzwords/no-ask', hedgy.isError === true, hedgy.content[0].text.slice(0, 120) + '…');

const long = await call('crm_save_draft', { lead_id: 1, channel: 'linkedin', body: 'word '.repeat(100) + 'Open to it?' });
check('guardrails reject over-length', long.isError === true && /too long/.test(long.content[0].text));

const good = await call('crm_save_draft', {
  lead_id: 1, channel: 'email', subject: 'Example SaaS inside Claude',
  body: 'Hi Jane, your public API already covers reports and store syncs. Wrapped as an MCP server, your merchants could pull those reports from inside Claude or ChatGPT. I can build a 2-minute demo of that from your public docs, free. Want me to send it over?',
});
check('clean draft is saved for approval', !good.isError && data(good).status === 'pending human approval');

const fu = data(await call('crm_schedule_followup', { lead_id: 1, in_days: 3, note: 'Bump with demo video' }));
check('crm_schedule_followup sets date', /^\d{4}-\d{2}-\d{2}$/.test(fu.follow_up_date), fu.follow_up_date);

const list = data(await call('crm_list_leads', { min_score: 60 }));
check('crm_list_leads filters by score', list.length === 1 && list[0].status === 'drafted');

const disq = await call('crm_add_lead', { company: 'Has MCP Inc', domain: 'hasmcp.io', summary: 'Already ships an MCP server.', source_url: 'x' });
await call('crm_record_research', { lead_id: data(disq).lead_id, signals: ['Official MCP server on GitHub'], fit_score: 10, fit_reasons: 'Already has MCP.', disqualify: true });
check('cannot draft for disqualified lead', (await call('crm_save_draft', { lead_id: data(disq).lead_id, channel: 'x', body: 'Your API is great and could work inside Claude. Interested?' })).isError === true);

check('bad input rejected by schema', (await call('crm_record_research', { lead_id: 1, signals: [], fit_score: 150, fit_reasons: 'x' })).isError === true);

srv.kill();
console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
process.exit(failures ? 1 : 0);
