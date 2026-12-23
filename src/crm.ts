// Tiny CRM (SQLite). In a client build this is swapped for HubSpot/Pipedrive/Attio/Sheets via their APIs.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const DB_PATH = process.env.CRM_DB ?? resolve(here, '../data/crm.db');
mkdirSync(dirname(DB_PATH), { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS leads (
    id INTEGER PRIMARY KEY,
    company TEXT NOT NULL,
    domain TEXT NOT NULL UNIQUE,
    website TEXT,
    summary TEXT,
    source_url TEXT,
    contact_name TEXT, contact_role TEXT, contact_url TEXT,
    signals TEXT,            -- JSON array of evidence strings
    fit_score INTEGER,       -- 0-100
    fit_reasons TEXT,
    status TEXT NOT NULL DEFAULT 'new',  -- new|researched|drafted|approved|sent|replied|won|lost|disqualified
    follow_up_date TEXT,
    created TEXT NOT NULL, updated TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS drafts (
    id INTEGER PRIMARY KEY,
    lead_id INTEGER NOT NULL REFERENCES leads(id),
    channel TEXT NOT NULL, subject TEXT, body TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',  -- pending|approved|rejected
    created TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS activity (
    id INTEGER PRIMARY KEY,
    lead_id INTEGER REFERENCES leads(id),
    type TEXT NOT NULL, note TEXT, created TEXT NOT NULL
  );
`);

export const now = () => new Date().toISOString();
export const localDate = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function normalizeDomain(input: string) {
  return input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split(/[/?#]/)[0];
}

export function log(lead_id: number | null, type: string, note: string) {
  db.prepare('INSERT INTO activity (lead_id,type,note,created) VALUES (?,?,?,?)').run(lead_id, type, note, now());
}

// Outreach guardrails: the agent's drafts must pass these before they are saved.
// Mirrors the "audacity rules": no hedging, no stale AI-speak, short.
export const BANNED_PHRASES = [
  'just wanted', 'just checking', 'i think', 'maybe', 'sorry to bother', 'hope this finds you',
  'leverage ai', 'cutting-edge', 'cutting edge', 'revolutionize', 'game-changer', 'game changer',
  "in today's fast-paced", 'synergy', 'circle back', 'touch base', 'i am a developer with',
  'chatbot for your website', 'quick call', 'hop on a call',
];
export const MAX_WORDS = { email: 120, linkedin: 80, x: 60 } as const;

export function checkDraft(channel: keyof typeof MAX_WORDS, body: string) {
  const problems: string[] = [];
  const lower = body.toLowerCase();
  for (const p of BANNED_PHRASES) if (lower.includes(p)) problems.push(`remove "${p}"`);
  const words = body.split(/\s+/).filter(Boolean).length;
  if (words > MAX_WORDS[channel]) problems.push(`too long: ${words} words (max ${MAX_WORDS[channel]} for ${channel})`);
  if (!/\?\s*$|\?["')\]]?\s*$/m.test(body.trim().split('\n').slice(-3).join('\n')))
    problems.push('end with a direct question / clear ask');
  return problems;
}
