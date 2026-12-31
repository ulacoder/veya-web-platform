-- The queue of photos waiting for the AI. The AI server takes one photo at a time (about 45 s each), so the photos wait
-- here and not in the doctor's browser.

CREATE TABLE analysis_jobs (
  clinic_id    uuid NOT NULL,
  screening_id uuid NOT NULL,
  state        text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'running', 'done', 'failed')),
  attempts     smallint NOT NULL DEFAULT 0,
  run_after    timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz, -- a worker that crashed loses the job at this time
  last_error   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (clinic_id, screening_id),
  FOREIGN KEY (clinic_id, screening_id) REFERENCES screenings ON DELETE CASCADE
);
CREATE INDEX analysis_jobs_due ON analysis_jobs (run_after) WHERE state IN ('waiting', 'running');

ALTER TABLE analysis_jobs ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_clinic ON analysis_jobs USING (clinic_id = current_clinic()) WITH CHECK (clinic_id = current_clinic());
GRANT SELECT, INSERT, DELETE, UPDATE ON analysis_jobs TO veya_app;

-- Gives out the next job, but never more than "parallel" at once over all workers and servers.
CREATE FUNCTION claim_job(parallel integer, lease_seconds integer) RETURNS TABLE (clinic_id uuid, screening_id uuid, attempts smallint)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = veya, pg_temp AS $$
#variable_conflict use_column
BEGIN
  PERFORM pg_advisory_xact_lock(838593);
  IF (SELECT count(*) FROM analysis_jobs WHERE state = 'running' AND locked_until > now()) >= parallel THEN RETURN; END IF;
  RETURN QUERY
    UPDATE analysis_jobs j SET state = 'running', attempts = j.attempts + 1, locked_until = now() + make_interval(secs => lease_seconds)
    FROM (SELECT d.clinic_id, d.screening_id FROM analysis_jobs d
          WHERE (d.state = 'waiting' AND d.run_after <= now()) OR (d.state = 'running' AND d.locked_until <= now())
          ORDER BY d.run_after LIMIT 1 FOR UPDATE) due
    WHERE j.clinic_id = due.clinic_id AND j.screening_id = due.screening_id
    RETURNING j.clinic_id, j.screening_id, j.attempts;
END $$;
REVOKE ALL ON FUNCTION claim_job FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_job TO veya_app;
