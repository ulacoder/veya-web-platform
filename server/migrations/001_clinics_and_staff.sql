-- Clinics, staff accounts, sign-in and the activity log.
-- The server connects as veya_app, which owns nothing: row level security below applies to every query it makes.

DO $$ BEGIN
  CREATE ROLE veya_app NOLOGIN;
EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
END $$;
GRANT USAGE ON SCHEMA veya TO veya_app;

-- The server sets both values at the start of every transaction. Without them no row is visible.
CREATE FUNCTION current_clinic() RETURNS uuid LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('veya.clinic_id', true), '')::uuid $$;
CREATE FUNCTION current_person() RETURNS uuid LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('veya.user_id', true), '')::uuid $$;

CREATE TABLE clinics (
  id         uuid PRIMARY KEY,
  name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id            uuid PRIMARY KEY,
  email         text NOT NULL CONSTRAINT users_email_unique UNIQUE CHECK (email = lower(email)),
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  password_hash text NOT NULL,
  last_login_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- One person may work in several clinics. A membership is switched off, never deleted: screenings refer to it.
CREATE TABLE memberships (
  clinic_id  uuid NOT NULL REFERENCES clinics,
  user_id    uuid NOT NULL REFERENCES users,
  role       text NOT NULL CHECK (role IN ('owner', 'admin', 'doctor', 'nurse')),
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (clinic_id, user_id)
);
CREATE INDEX memberships_of_user ON memberships (user_id);
CREATE UNIQUE INDEX one_owner_per_clinic ON memberships (clinic_id) WHERE role = 'owner';

-- Only hashes of tokens are stored: a stolen copy of the database does not let anyone in.
CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL,
  clinic_id  uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (clinic_id, user_id) REFERENCES memberships
);
CREATE INDEX sessions_of_user ON sessions (user_id);

CREATE TABLE invites (
  clinic_id   uuid NOT NULL REFERENCES clinics,
  id          uuid NOT NULL,
  email       text NOT NULL CHECK (email = lower(email)),
  role        text NOT NULL CHECK (role IN ('admin', 'doctor', 'nurse')),
  token_hash  text NOT NULL UNIQUE,
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at  timestamptz,
  PRIMARY KEY (clinic_id, id),
  FOREIGN KEY (clinic_id, created_by) REFERENCES memberships
);

CREATE TABLE password_resets (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL,
  clinic_id  uuid NOT NULL,
  created_by uuid REFERENCES users, -- empty: made on the server with "reset-link"
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  FOREIGN KEY (clinic_id, user_id) REFERENCES memberships
);

CREATE TABLE login_attempts (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email_hash text NOT NULL,
  ip         text NOT NULL,
  at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_attempts_at ON login_attempts (at);

CREATE TABLE audit_log (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES clinics,
  user_id   uuid REFERENCES users,
  action    text NOT NULL,
  target    text, -- an id or a role, never a patient's name
  ip        text,
  at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_recent ON audit_log (clinic_id, id DESC);
CREATE FUNCTION refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END $$;
CREATE TRIGGER audit_log_keep_rows BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION refuse_change();
CREATE TRIGGER audit_log_keep_all BEFORE TRUNCATE ON audit_log FOR EACH STATEMENT EXECUTE FUNCTION refuse_change();

ALTER TABLE clinics         ENABLE ROW LEVEL SECURITY;
ALTER TABLE users           ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships     ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions        ENABLE ROW LEVEL SECURITY;
ALTER TABLE invites         ENABLE ROW LEVEL SECURITY;
ALTER TABLE password_resets ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log       ENABLE ROW LEVEL SECURITY;

CREATE POLICY own_clinic ON clinics USING (id = current_clinic() OR EXISTS
  (SELECT 1 FROM memberships m WHERE m.clinic_id = clinics.id AND m.user_id = current_person())) WITH CHECK (id = current_clinic());
CREATE POLICY own_clinic ON memberships USING (clinic_id = current_clinic() OR user_id = current_person()) WITH CHECK (clinic_id = current_clinic());
CREATE POLICY colleagues ON users FOR SELECT USING (id = current_person() OR EXISTS
  (SELECT 1 FROM memberships m WHERE m.user_id = users.id AND m.clinic_id = current_clinic()));
CREATE POLICY self_insert ON users FOR INSERT WITH CHECK (id = current_person());
CREATE POLICY self_update ON users FOR UPDATE USING (id = current_person()) WITH CHECK (id = current_person());
CREATE POLICY own_session ON sessions USING (user_id = current_person() OR clinic_id = current_clinic()) WITH CHECK (user_id = current_person());
CREATE POLICY own_clinic ON invites USING (clinic_id = current_clinic()) WITH CHECK (clinic_id = current_clinic());
CREATE POLICY own_clinic ON password_resets USING (clinic_id = current_clinic()) WITH CHECK (clinic_id = current_clinic());
CREATE POLICY own_clinic ON audit_log USING (clinic_id = current_clinic()) WITH CHECK (clinic_id = current_clinic());

GRANT SELECT, INSERT, UPDATE (name) ON clinics TO veya_app;
-- Everything about a person except the password hash.
GRANT SELECT (id, email, name, last_login_at, created_at), INSERT, UPDATE (name, password_hash, last_login_at) ON users TO veya_app;
GRANT SELECT, INSERT, UPDATE (role, active) ON memberships TO veya_app;
GRANT SELECT, INSERT, DELETE, UPDATE (clinic_id) ON sessions TO veya_app;
GRANT SELECT, INSERT, UPDATE (accepted_at, revoked_at) ON invites TO veya_app;
GRANT SELECT, INSERT, UPDATE (used_at) ON password_resets TO veya_app;
GRANT SELECT, INSERT, DELETE ON login_attempts TO veya_app;
GRANT SELECT, INSERT ON audit_log TO veya_app;

-- Before sign-in the clinic is not known yet. These functions are the only way around the row security, and each of
-- them answers one narrow question.
CREATE FUNCTION find_login(wanted text) RETURNS TABLE (id uuid, password_hash text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = veya, pg_temp
  AS $$ SELECT u.id, u.password_hash FROM users u WHERE u.email = wanted $$;

CREATE FUNCTION find_session(wanted text) RETURNS TABLE (user_id uuid, clinic_id uuid, role text, name text, email text, clinic text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = veya, pg_temp
  AS $$ SELECT s.user_id, s.clinic_id, m.role, u.name, u.email, c.name
        FROM sessions s JOIN memberships m USING (clinic_id, user_id) JOIN users u ON u.id = s.user_id JOIN clinics c ON c.id = s.clinic_id
        WHERE s.token_hash = wanted AND s.expires_at > now() AND m.active $$;

CREATE FUNCTION find_invite(wanted text) RETURNS TABLE (id uuid, clinic_id uuid, clinic text, email text, role text, user_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = veya, pg_temp
  AS $$ SELECT i.id, i.clinic_id, c.name, i.email, i.role, u.id
        FROM invites i JOIN clinics c ON c.id = i.clinic_id LEFT JOIN users u ON u.email = i.email
        WHERE i.token_hash = wanted AND i.expires_at > now() AND i.accepted_at IS NULL AND i.revoked_at IS NULL $$;

-- An administrator must not take over an account that also opens another clinic.
CREATE FUNCTION works_elsewhere(person uuid, clinic uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = veya, pg_temp
  AS $$ SELECT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = person AND m.clinic_id <> clinic AND m.active) $$;

CREATE FUNCTION find_reset(wanted text) RETURNS TABLE (user_id uuid, clinic_id uuid, email text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = veya, pg_temp
  AS $$ SELECT r.user_id, r.clinic_id, u.email FROM password_resets r JOIN users u ON u.id = r.user_id
        WHERE r.token_hash = wanted AND r.expires_at > now() AND r.used_at IS NULL
          AND (r.created_by IS NULL OR NOT works_elsewhere(r.user_id, r.clinic_id)) $$;

CREATE FUNCTION remove_expired_logins() RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = veya, pg_temp
  AS $$ DELETE FROM sessions WHERE expires_at < now();
        DELETE FROM login_attempts WHERE at < now() - interval '1 day';
        DELETE FROM password_resets WHERE expires_at < now() - interval '30 days';
        DELETE FROM invites WHERE accepted_at IS NULL AND expires_at < now() - interval '30 days' $$;

REVOKE ALL ON FUNCTION find_login, find_session, find_invite, find_reset, works_elsewhere, remove_expired_logins FROM PUBLIC;
GRANT EXECUTE ON FUNCTION find_login, find_session, find_invite, find_reset, works_elsewhere, remove_expired_logins TO veya_app;
