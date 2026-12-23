// Human side of the loop: view the pipeline, approve/reject drafts, mark sent.
// Usage: npm run pipeline | npm run approve -- <draft_id> | npm run reject -- <draft_id> | npm run sent -- <draft_id>
import { writeFileSync } from 'node:fs';
import { db, now, log } from './crm.js';

type Row = Record<string, any>;
const [cmd = 'view', idArg] = process.argv.slice(2);

function setDraft(status: 'approved' | 'rejected' | 'sent') {
  const id = Number(idArg);
  const d = db.prepare('SELECT * FROM drafts WHERE id=?').get(id) as Row | undefined;
  if (!d) return console.error(`No draft ${idArg}`), process.exit(1);
  if (status === 'sent') {
    if (d.status !== 'approved') return console.error('Approve the draft before marking it sent.'), process.exit(1);
    db.prepare(`UPDATE leads SET status='sent', updated=? WHERE id=?`).run(now(), d.lead_id);
  } else {
    db.prepare('UPDATE drafts SET status=? WHERE id=?').run(status, id);
    if (status === 'approved') db.prepare(`UPDATE leads SET status='approved', updated=? WHERE id=?`).run(now(), d.lead_id);
  }
  log(d.lead_id, `draft_${status}`, `draft #${id}`);
  console.log(`Draft #${id} → ${status}`);
  if (status === 'approved') console.log(`\n--- copy & send ---\n${d.subject ? `Subject: ${d.subject}\n\n` : ''}${d.body}\n`);
}

function view() {
  const leads = db.prepare('SELECT * FROM leads ORDER BY fit_score DESC NULLS LAST, id').all() as Row[];
  const drafts = db.prepare(`SELECT * FROM drafts WHERE status='pending' ORDER BY id`).all() as Row[];
  const byStatus = db.prepare('SELECT status, COUNT(*) n FROM leads GROUP BY status').all() as Row[];

  let md = `# Lead pipeline (${new Date().toLocaleString()})\n\n`;
  md += byStatus.map((s) => `**${s.status}**: ${s.n}`).join(' · ') + '\n\n';
  md += '| # | Company | Score | Status | Contact | Follow-up | Why |\n|---|---|---|---|---|---|---|\n';
  for (const l of leads)
    md += `| ${l.id} | [${l.company}](https://${l.domain}) | ${l.fit_score ?? '-'} | ${l.status} | ${l.contact_name ? `${l.contact_name}${l.contact_role ? `, ${l.contact_role}` : ''}` : '-'} | ${l.follow_up_date ?? '-'} | ${(l.fit_reasons ?? '').replace(/\|/g, '/').slice(0, 140)} |\n`;
  md += `\n## Drafts awaiting your approval (${drafts.length})\n`;
  for (const d of drafts) {
    const l = leads.find((x) => x.id === d.lead_id)!;
    md += `\n### Draft #${d.id}: ${l.company} (${d.channel})\n`;
    if (l.signals) md += `Evidence:\n${JSON.parse(l.signals).map((s: string) => `- ${s}`).join('\n')}\n\n`;
    md += `${d.subject ? `**Subject:** ${d.subject}\n\n` : ''}${d.body.split('\n').map((x: string) => `> ${x}`).join('\n')}\n`;
    md += `\n\`npm run approve -- ${d.id}\` · \`npm run reject -- ${d.id}\`\n`;
  }
  writeFileSync('pipeline.md', md);
  console.log(md);
  console.log('(saved to pipeline.md)');
}

if (cmd === 'approve') setDraft('approved');
else if (cmd === 'reject') setDraft('rejected');
else if (cmd === 'sent') setDraft('sent');
else view();
