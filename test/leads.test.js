import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, addUser } from './helpers.js';

test('health check responds', async () => {
  const t = await startTestServer();
  const res = await t.request('/api/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true });
  await t.close();
});

test('enquiry form creates a lead and sends a thank-you email', async () => {
  const t = await startTestServer();
  const res = await t.request('/api/leads', {
    method: 'POST',
    body: { name: 'Test Person', email: 'test@mail.example', message: 'Hello' },
  });
  assert.equal(res.status, 201);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
  await t.close();
});

test('enquiry form rejects a missing email', async () => {
  const t = await startTestServer();
  const res = await t.request('/api/leads', { method: 'POST', body: { name: 'A', message: 'Hi' } });
  assert.equal(res.status, 400);
  await t.close();
});

test('admin can list leads', async () => {
  const t = await startTestServer();
  addUser(t.db, { id: 1, role: 'admin', team: 'sales' });
  await t.request('/api/leads', { method: 'POST', body: { name: 'A', email: 'a@mail.example', message: 'Hi' } });
  const res = await t.request('/api/leads', { userId: 1 });
  assert.equal(res.status, 200);
  assert.equal(res.body.length, 1);
  await t.close();
});


test('daily digest includes the full previous IST calendar day, including late-night leads', async () => {
  const { digestWindow } = await import('../server/lib/digest.js');
  const now = new Date('2026-12-22T03:30:00.000Z'); // 9:00 AM IST
  const window = digestWindow(now);
  assert.equal(window.ymd, '2026-12-21');
  assert.equal(window.start.toISOString(), '2026-12-20T18:30:00.000Z');
  assert.equal(window.end.toISOString(), '2026-12-21T18:30:00.000Z');

  const t = await startTestServer({ clock: () => now });
  const insert = t.db.prepare(
    'INSERT INTO leads (name, email, message, team, created_at) VALUES (?, ?, ?, ?, ?)',
  );
  insert.run('Early IST', 'early@test.example', 'Hi', 'sales', '2026-12-20T18:30:00.000Z');
  insert.run('Late IST', 'late@test.example', 'Hi', 'sales', '2026-12-21T18:29:59.999Z');
  insert.run('Outside window', 'outside@test.example', 'Hi', 'sales', '2026-12-21T18:30:00.000Z');

  const result = await t.request('/api/internal/digest', { method: 'POST' });
  assert.equal(result.body.date, '2026-12-21');
  assert.equal(result.body.count, 2);
  assert.deepEqual(result.body.leads.map((lead) => lead.name), ['Early IST', 'Late IST']);
  await t.close();
});

test('today counter is calculated from persistent leads using IST boundaries', async () => {
  const now = new Date('2026-12-22T03:30:00.000Z'); // 9:00 AM IST
  const t = await startTestServer({ clock: () => now });
  const insert = t.db.prepare(
    'INSERT INTO leads (name, email, message, team, created_at) VALUES (?, ?, ?, ?, ?)',
  );
  insert.run('Today start', 'a@test.example', 'Hi', 'sales', '2026-12-21T18:30:00.000Z');
  insert.run('Today later', 'b@test.example', 'Hi', 'sales', '2026-12-22T03:00:00.000Z');
  insert.run('Yesterday', 'c@test.example', 'Hi', 'sales', '2026-12-21T18:29:59.999Z');
  const res = await t.request('/api/stats');
  assert.deepEqual(res.body, { leadsToday: 2 });
  await t.close();
});

test('lead list uses indexed joins and returns owner and note counts', async () => {
  const t = await startTestServer();
  addUser(t.db, { id: 1, role: 'admin', team: 'sales' });
  addUser(t.db, { id: 2, role: 'member', team: 'sales' });
  const created = await t.request('/api/leads', {
    method: 'POST', body: { name: 'Indexed', email: 'indexed@test.example', message: 'Hi' },
  });
  t.db.prepare('INSERT INTO notes (lead_id, author_id, body, content) VALUES (?, ?, ?, ?)')
    .run(created.body.id, 2, 'A note', 'A note');
  const res = await t.request('/api/leads', { userId: 1 });
  assert.equal(res.body[0].owner_name, null);
  assert.equal(res.body[0].notes_count, 1);
  const indexes = t.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((x) => x.name);
  assert.ok(indexes.includes('idx_leads_created_at'));
  assert.ok(indexes.includes('idx_notes_lead_id'));
  await t.close();
});

test('manager can only see leads belonging to their own team, including detail and notes routes', async () => {
  const t = await startTestServer();
  addUser(t.db, { id: 10, role: 'manager', team: 'sales' });
  const sales = t.db.prepare(
    "INSERT INTO leads (name, email, message, team) VALUES ('Sales lead', 's@test.example', 'Hi', 'sales')",
  ).run();
  const accounts = t.db.prepare(
    "INSERT INTO leads (name, email, message, team) VALUES ('Accounts lead', 'a@test.example', 'Hi', 'accounts')",
  ).run();
  const list = await t.request('/api/leads', { userId: 10 });
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.map((lead) => lead.name), ['Sales lead']);
  assert.equal((await t.request(`/api/leads/${Number(accounts.lastInsertRowid)}`, { userId: 10 })).status, 404);
  assert.equal((await t.request(`/api/leads/${Number(accounts.lastInsertRowid)}/notes`, {
    method: 'POST', userId: 10, body: { text: 'Not allowed' },
  })).status, 404);
  assert.equal((await t.request(`/api/leads/${Number(sales.lastInsertRowid)}`, { userId: 10 })).status, 200);
  await t.close();
});

test('notes migration backfills existing body values when content is null', async () => {
  const t = await startTestServer();
  addUser(t.db, { id: 1, role: 'admin', team: 'sales' });
  const lead = t.db.prepare(
    "INSERT INTO leads (name, email, message, team) VALUES ('Note owner', 'n@test.example', 'Hi', 'sales')",
  ).run();
  const note = t.db.prepare(
    'INSERT INTO notes (lead_id, author_id, body, content) VALUES (?, 1, ?, NULL)',
  ).run(lead.lastInsertRowid, 'Preserve this legacy note');
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const { dirname, resolve } = await import('node:path');
  const migrationPath = resolve(dirname(fileURLToPath(import.meta.url)), '../server/migrations/004_data_integrity_and_indexes.sql');
  t.db.exec(readFileSync(migrationPath, 'utf8'));
  assert.equal(t.db.prepare('SELECT content FROM notes WHERE id = ?').get(note.lastInsertRowid).content, 'Preserve this legacy note');
  await t.close();
});

test('repeated submission ID creates one lead and sends one thank-you email', async () => {
  const t = await startTestServer();
  const payload = {
    name: 'Repeat Person', email: 'repeat@test.example', message: 'Hello',
    submission_id: 'retry-123',
  };
  const first = await t.request('/api/leads', { method: 'POST', body: payload });
  const second = await t.request('/api/leads', { method: 'POST', body: payload });
  assert.equal(first.status, 201);
  assert.equal(second.status, 200);
  assert.equal(second.body.duplicate, true);
  assert.equal(second.body.id, first.body.id);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
  await t.close();
});
