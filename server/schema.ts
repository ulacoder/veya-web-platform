// Database schema. Each entry runs once, in order; never edit an entry that has already shipped, add a new one.
// Everything lives in its own schema "veya": Supabase publishes "public" over its REST API, "veya" stays private.
export const MIGRATIONS: { id: number; sql: string }[] = [
  {
    id: 1,
    sql: `
      CREATE TABLE veya.clinics (
        id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name        text NOT NULL,
        created_at  timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE veya.users (
        id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        clinic_id     uuid NOT NULL REFERENCES veya.clinics(id),
        email         text NOT NULL UNIQUE CHECK (email = lower(email)),
        name          text NOT NULL,
        role          text NOT NULL CHECK (role IN ('admin', 'doctor')),
        password_hash text NOT NULL,
        must_change_password boolean NOT NULL DEFAULT false,
        active        boolean NOT NULL DEFAULT true,
        created_at    timestamptz NOT NULL DEFAULT now(),
        last_login_at timestamptz,
        UNIQUE (clinic_id, id)
      );
      CREATE TABLE veya.sessions (
        token_hash  text PRIMARY KEY,
        user_id     uuid NOT NULL REFERENCES veya.users(id) ON DELETE CASCADE,
        expires_at  timestamptz NOT NULL,
        created_at  timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX sessions_user ON veya.sessions (user_id);
      CREATE TABLE veya.login_failures (
        id     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        email  text NOT NULL,
        ip     text NOT NULL,
        at     timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX login_failures_at ON veya.login_failures (at);
      CREATE TABLE veya.patients (
        id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        clinic_id  uuid NOT NULL REFERENCES veya.clinics(id),
        code       text NOT NULL,
        name       text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (clinic_id, code, name),
        UNIQUE (clinic_id, id)
      );
      CREATE TABLE veya.screenings (
        clinic_id   uuid NOT NULL,
        record_id   text NOT NULL,
        patient_id  uuid NOT NULL,
        user_id     uuid NOT NULL,
        eye         text NOT NULL CHECK (eye IN ('OD', 'OS')),
        risk        text NOT NULL CHECK (risk IN ('High risk', 'Normal')),
        dr          text NOT NULL,
        glaucoma    text NOT NULL,
        cataract    text NOT NULL,
        scanned_at  timestamptz NOT NULL,
        summary     jsonb NOT NULL,
        details     jsonb NOT NULL,
        created_at  timestamptz NOT NULL DEFAULT now(),
        deleted_at  timestamptz,
        PRIMARY KEY (clinic_id, record_id),
        FOREIGN KEY (clinic_id, patient_id) REFERENCES veya.patients (clinic_id, id),
        FOREIGN KEY (clinic_id, user_id)    REFERENCES veya.users (clinic_id, id)
      );
      CREATE INDEX screenings_recent ON veya.screenings (clinic_id, scanned_at DESC) WHERE deleted_at IS NULL;
      CREATE TABLE veya.audit_log (
        id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        clinic_id  uuid NOT NULL REFERENCES veya.clinics(id),
        user_id    uuid REFERENCES veya.users(id),
        action     text NOT NULL,
        target     text,
        ip         text,
        at         timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX audit_recent ON veya.audit_log (clinic_id, id DESC);
      CREATE FUNCTION veya.audit_is_append_only() RETURNS trigger LANGUAGE plpgsql AS $f$
        BEGIN RAISE EXCEPTION 'audit_log is append-only'; END $f$;
      CREATE TRIGGER audit_no_change BEFORE UPDATE OR DELETE ON veya.audit_log
        FOR EACH ROW EXECUTE FUNCTION veya.audit_is_append_only();
      CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON veya.audit_log
        FOR EACH STATEMENT EXECUTE FUNCTION veya.audit_is_append_only();
    `,
  },
];
