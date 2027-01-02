-- Sign-in with a code from the phone, password links by email, signs of life of the server's parts, how long screenings
-- are kept.

-- ---------------------------------------------------------------- the code
ALTER TABLE users
  ADD COLUMN totp_secret bytea, -- encrypted with DATA_KEY; set but not "on" while the person is still connecting the phone
  ADD COLUMN totp_on     boolean NOT NULL DEFAULT false,
  ADD COLUMN totp_step   bigint NOT NULL DEFAULT 0, -- the newest code that was used: nobody can use it a second time
  ADD CHECK (NOT totp_on OR totp_secret IS NOT NULL);
GRANT SELECT (totp_on, totp_step), UPDATE (totp_secret, totp_on, totp_step) ON users TO veya_app;

-- For a lost phone. Only hashes, and a used one is deleted.
CREATE TABLE recovery_codes (
  user_id   uuid NOT NULL REFERENCES users,
  code_hash text NOT NULL,
  PRIMARY KEY (user_id, code_hash)
);
ALTER TABLE recovery_codes ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_codes ON recovery_codes USING (user_id = current_person()) WITH CHECK (user_id = current_person());
GRANT SELECT, INSERT, DELETE ON recovery_codes TO veya_app;

DROP FUNCTION find_login(text);
CREATE FUNCTION find_login(wanted text) RETURNS TABLE (id uuid, password_hash text, totp_on boolean, totp_secret bytea)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = veya, pg_temp
  AS $$ SELECT u.id, u.password_hash, u.totp_on, u.totp_secret FROM users u WHERE u.email = wanted $$;

-- A colleague lost both the phone and the spare codes. Like a password link, not for someone who also works elsewhere.
CREATE FUNCTION switch_code_off(person uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = veya, pg_temp AS $$
BEGIN
  IF works_elsewhere(person, current_clinic()) OR NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = person AND m.clinic_id = current_clinic()) THEN RETURN false; END IF;
  DELETE FROM recovery_codes r WHERE r.user_id = person;
  UPDATE users u SET totp_on = false, totp_secret = NULL WHERE u.id = person;
  RETURN true;
END $$;

-- ---------------------------------------------------------------- "I forgot my password", only on a server that sends letters
CREATE FUNCTION request_reset(wanted text, hash text) RETURNS TABLE (user_id uuid, clinic_id uuid)
  LANGUAGE sql SECURITY DEFINER SET search_path = veya, pg_temp
  AS $$ INSERT INTO password_resets (token_hash, user_id, clinic_id, expires_at)
        SELECT hash, u.id, m.clinic_id, now() + interval '1 hour' FROM users u JOIN memberships m ON m.user_id = u.id
        WHERE u.email = wanted AND m.active
          AND (SELECT count(*) FROM password_resets r WHERE r.user_id = u.id AND r.created_at > now() - interval '1 hour') < 3
        ORDER BY m.created_at LIMIT 1
        RETURNING password_resets.user_id, password_resets.clinic_id $$;

-- ---------------------------------------------------------------- is everything alive?
-- The worker and the backup write here that they are alive. Nothing of a clinic is in this table.
CREATE TABLE heartbeats (
  name text PRIMARY KEY CHECK (name IN ('worker', 'backup')),
  at   timestamptz NOT NULL DEFAULT now()
);
INSERT INTO heartbeats (name) VALUES ('worker'), ('backup');
GRANT SELECT, UPDATE ON heartbeats TO veya_app;

CREATE FUNCTION queue_state() RETURNS TABLE (waiting integer, oldest_minutes integer, failed_last_hour integer)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = veya, pg_temp
  AS $$ SELECT count(*)::int, coalesce(extract(epoch FROM now() - min(created_at)) / 60, 0)::int,
               (SELECT count(*)::int FROM screenings WHERE status = 'failed' AND finished_at > now() - interval '1 hour')
        FROM analysis_jobs WHERE state IN ('waiting', 'running') $$;

-- ---------------------------------------------------------------- how long screenings are kept
ALTER TABLE clinics ADD COLUMN keep_years smallint CHECK (keep_years BETWEEN 1 AND 50); -- empty: for ever
GRANT UPDATE (keep_years) ON clinics TO veya_app;

-- Marks them as deleted. The daily clean-up erases what was deleted a month ago, so a wrong choice can be put right.
CREATE FUNCTION expire_screenings() RETURNS integer
  LANGUAGE sql SECURITY DEFINER SET search_path = veya, pg_temp
  AS $$ WITH old AS (UPDATE screenings s SET deleted_at = now() FROM clinics c
          WHERE c.id = s.clinic_id AND s.deleted_at IS NULL AND s.status NOT IN ('uploading', 'queued')
            AND s.taken_at < now() - make_interval(years => c.keep_years) RETURNING 1)
        SELECT count(*)::int FROM old $$;

REVOKE ALL ON FUNCTION find_login, switch_code_off, request_reset, queue_state, expire_screenings FROM PUBLIC;
GRANT EXECUTE ON FUNCTION find_login, switch_code_off, request_reset, queue_state, expire_screenings TO veya_app;
