const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const SALES_HEAD = 'sales-head@leaddesk.example';

// Returns UTC instants for a calendar day in India Standard Time.
// Do not rely on the host's local timezone (Lambda runtimes commonly use UTC).
export function istDayWindow(now = new Date(), { previousDay = false } = {}) {
  const istDate = new Date(now.getTime() + IST_OFFSET_MS);
  if (previousDay) istDate.setUTCDate(istDate.getUTCDate() - 1);
  const ymd = istDate.toISOString().slice(0, 10);
  const [year, month, day] = ymd.split('-').map(Number);
  const startMs = Date.UTC(year, month - 1, day) - IST_OFFSET_MS;
  return {
    ymd,
    start: new Date(startMs),
    end: new Date(startMs + DAY_MS),
  };
}

// The daily summary covers the previous calendar day in India (IST).
export function digestWindow(now = new Date()) {
  return istDayWindow(now, { previousDay: true });
}

export async function runDigest(db, mailer, now = new Date()) {
  const { ymd, start, end } = digestWindow(now);
  const leads = db
    .prepare('SELECT id, name, email, team, created_at FROM leads WHERE created_at >= ? AND created_at < ? ORDER BY created_at')
    .all(start.toISOString(), end.toISOString());

  const lines = leads.map((l) => `- ${l.name} (${l.email}), ${l.team}`);
  const body = leads.length ? `${leads.length} new leads on ${ymd}:\\n${lines.join('\\n')}` : `No new leads on ${ymd}.`;
  await mailer.send({ to: SALES_HEAD, subject: `Lead summary for ${ymd}`, body });

  return { date: ymd, count: leads.length, leads };
}
