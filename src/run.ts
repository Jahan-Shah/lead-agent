// Runs the agent headless on Claude Code (works with a Claude subscription: no API key needed for personal use).
// Usage: npm run agent -- [--count 3] ["custom ICP description"]
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const countIdx = args.indexOf('--count');
const count = countIdx >= 0 ? Number(args.splice(countIdx, 2)[1]) : 3;
const icp =
  args.join(' ').trim() ||
  'B2B SaaS companies with 10–300 employees that have a public API or developer docs but no MCP server yet. Prefer developer tools, analytics, ecommerce tooling and vertical SaaS.';

// MCP config with absolute paths so the agent can run from anywhere.
const mcpConfig = resolve(root, '.mcp.runtime.json');
writeFileSync(
  mcpConfig,
  JSON.stringify({
    mcpServers: { crm: { command: resolve(root, 'node_modules/.bin/tsx'), args: [resolve(root, 'src/crm-server.ts')] } },
  }),
);

const task = `Find and qualify ${count} new leads.\n\nICP: ${icp}\n\nToday is ${new Date().toDateString()}.`;
const claudeArgs = [
  '-p', task,
  '--append-system-prompt-file', resolve(root, 'agent/PROMPT.md'),
  '--mcp-config', mcpConfig,
  '--strict-mcp-config',
  '--allowedTools', 'mcp__crm', 'WebSearch', 'WebFetch',
  '--disallowedTools', 'Bash', 'Edit', 'Write', 'NotebookEdit',
  '--setting-sources', 'project',
  '--output-format', 'stream-json', '--verbose',
];

console.log(`\n🤖 Lead agent: finding ${count} leads\n   ICP: ${icp}\n`);
const child = spawn('claude', claudeArgs, { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] });

const icons: Record<string, string> = {
  WebSearch: '🔎', WebFetch: '🌐', crm_check_duplicate: '🧹', crm_add_lead: '➕', crm_record_research: '📊',
  crm_save_draft: '✍️ ', crm_schedule_followup: '📅', crm_list_leads: '📋', Agent: '🧑‍🔬',
};
const short = (v: unknown) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > 90 ? s.slice(0, 87) + '…' : s;
};

createInterface({ input: child.stdout! }).on('line', (line) => {
  let ev: any;
  try { ev = JSON.parse(line); } catch { return; }
  if (ev.type === 'assistant') {
    for (const block of ev.message?.content ?? []) {
      if (block.type !== 'tool_use') continue;
      const name = String(block.name).replace(/^mcp__crm__/, '');
      if (name === 'ToolSearch') continue;
      const i = block.input ?? {};
      const detail = i.query ?? i.url ?? i.company ?? i.domain ?? (i.fit_score !== undefined ? `lead ${i.lead_id} → score ${i.fit_score}` : '');
      console.log(`${icons[name] ?? '🔧'} ${name.padEnd(22)} ${short(detail || i.lead_id || '')}`);
    }
  } else if (ev.type === 'user') {
    for (const block of ev.message?.content ?? []) {
      if (block.type === 'tool_result' && block.is_error) {
        const text = Array.isArray(block.content) ? block.content.map((c: any) => c.text).join(' ') : String(block.content);
        console.log(`   ↳ ⚠️  ${short(text)}`);
      }
    }
  } else if (ev.type === 'result') {
    console.log('\n' + (ev.result ?? '(no final report)'));
    console.log(`\n⏱  ${Math.round((ev.duration_ms ?? 0) / 1000)}s · ${ev.num_turns ?? '?'} turns${ev.total_cost_usd ? ` · API-equivalent cost $${ev.total_cost_usd.toFixed(2)}` : ''}`);
    console.log('Next: npm run pipeline   (review drafts, then npm run approve -- <draft_id>)');
  }
});
child.on('exit', (code) => process.exit(code ?? 0));
