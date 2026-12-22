-- Repair notes written before the content-column backfill was corrected.
UPDATE notes SET content = body WHERE content IS NULL;

-- Support the lead list's ordering, team scoping, and note counts.
CREATE INDEX IF NOT EXISTS idx_leads_created_at ON leads(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_leads_team_created_at ON leads(team, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notes_lead_id ON notes(lead_id);

-- A browser retry with the same submission ID must create only one lead.
CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_submission_id_unique
  ON leads(submission_id)
  WHERE submission_id IS NOT NULL;
