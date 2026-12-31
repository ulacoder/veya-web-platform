-- Patients, screenings, photos, the AI's answers and the doctors' own findings.
-- Every key starts with clinic_id, so a row of one clinic cannot refer to a row of another one.

ALTER TABLE clinics ADD COLUMN last_patient_number integer NOT NULL DEFAULT 0;
GRANT UPDATE (last_patient_number) ON clinics TO veya_app;

CREATE TABLE devices (
  clinic_id       uuid NOT NULL REFERENCES clinics,
  id              uuid NOT NULL,
  phone           text NOT NULL,
  lens            text NOT NULL,
  adapter_version text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  retired_at      timestamptz,
  PRIMARY KEY (clinic_id, id)
);

CREATE TABLE patients (
  clinic_id  uuid NOT NULL REFERENCES clinics,
  id         uuid NOT NULL,
  number     text NOT NULL CHECK (number !~ '^\d{12}$'), -- 12 digits would be an IIN, which is not stored
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  PRIMARY KEY (clinic_id, id),
  UNIQUE (clinic_id, number)
);

CREATE TABLE screenings (
  clinic_id    uuid NOT NULL,
  id           uuid NOT NULL, -- made by the browser, so sending the same screening twice never creates a copy
  patient_id   uuid NOT NULL,
  created_by   uuid NOT NULL,
  device_id    uuid,
  source       text NOT NULL CHECK (source IN ('app', 'import')), -- import: old history of a browser
  eye          text NOT NULL CHECK (eye IN ('OD', 'OS')),
  age          smallint CHECK (age BETWEEN 0 AND 130),
  notes        text NOT NULL DEFAULT '',
  language     text NOT NULL CHECK (language IN ('ru', 'kk', 'en')),
  photo_count  smallint NOT NULL CHECK (photo_count BETWEEN 1 AND 5), -- more than one: frames of a video
  taken_at     timestamptz NOT NULL,
  status       text NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'queued', 'done', 'unreadable', 'failed')),
  problem      text, -- why it is unreadable or failed
  -- The AI's answer combined over all photos; the answers themselves are in ai_results.
  needs_doctor boolean,
  dr           text CHECK (dr IN ('positive', 'negative', 'uncertain')),
  glaucoma     text CHECK (glaucoma IN ('positive', 'negative', 'uncertain')),
  cataract     text CHECK (cataract IN ('positive', 'negative', 'uncertain')),
  result       jsonb,
  main_photo   smallint NOT NULL DEFAULT 0,
  analysis_ms  integer,
  finished_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz,
  PRIMARY KEY (clinic_id, id),
  FOREIGN KEY (clinic_id, patient_id) REFERENCES patients,
  FOREIGN KEY (clinic_id, created_by) REFERENCES memberships,
  FOREIGN KEY (clinic_id, device_id) REFERENCES devices
);
CREATE INDEX screenings_recent ON screenings (clinic_id, taken_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX screenings_of_patient ON screenings (clinic_id, patient_id);

CREATE TABLE screening_images (
  clinic_id    uuid NOT NULL,
  id           uuid NOT NULL,
  screening_id uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('photo', 'preview', 'heatmap')),
  position     smallint NOT NULL, -- which photo of the screening
  disease      text CHECK (disease IN ('dr', 'glaucoma', 'cataract')), -- of a heatmap
  content_type text NOT NULL,
  bytes        integer NOT NULL,
  sha256       text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (clinic_id, id),
  UNIQUE NULLS NOT DISTINCT (clinic_id, screening_id, kind, position, disease),
  FOREIGN KEY (clinic_id, screening_id) REFERENCES screenings ON DELETE CASCADE
);

CREATE TABLE ai_results (
  clinic_id     uuid NOT NULL,
  screening_id  uuid NOT NULL,
  position      smallint NOT NULL,
  model         text NOT NULL,
  model_version text NOT NULL, -- changes when the model, its thresholds or its doubt zones change
  thresholds    jsonb NOT NULL,
  raw           jsonb NOT NULL, -- the whole answer; heatmaps are replaced with links to screening_images
  duration_ms   integer NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (clinic_id, screening_id, position),
  FOREIGN KEY (clinic_id, screening_id) REFERENCES screenings ON DELETE CASCADE
);

-- What the doctor found, kept apart from the AI's answer: the two are compared during the pilot and used to calibrate
-- the thresholds. A changed opinion is a new row.
CREATE TABLE doctor_reviews (
  clinic_id     uuid NOT NULL,
  id            uuid NOT NULL,
  screening_id  uuid NOT NULL,
  reviewer_id   uuid NOT NULL,
  reviewer_role text NOT NULL,
  basis         text NOT NULL CHECK (basis IN ('photo', 'exam')), -- looked at the photo, or examined the eye
  photo_ok      boolean NOT NULL,
  dr            text NOT NULL CHECK (dr IN ('yes', 'no', 'unsure')),
  dr_grade      smallint CHECK (dr_grade BETWEEN 1 AND 4),
  glaucoma      text NOT NULL CHECK (glaucoma IN ('yes', 'no', 'unsure')),
  cataract      text NOT NULL CHECK (cataract IN ('yes', 'no', 'unsure')),
  comment       text NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (clinic_id, id),
  CHECK (dr_grade IS NULL OR dr = 'yes'),
  FOREIGN KEY (clinic_id, screening_id) REFERENCES screenings ON DELETE CASCADE,
  FOREIGN KEY (clinic_id, reviewer_id) REFERENCES memberships
);
CREATE INDEX reviews_of_screening ON doctor_reviews (clinic_id, screening_id, created_at DESC);

CREATE TABLE consents (
  clinic_id    uuid NOT NULL,
  screening_id uuid NOT NULL,
  patient_id   uuid NOT NULL,
  recorded_by  uuid NOT NULL,
  text_version text NOT NULL,
  given_at     timestamptz NOT NULL,
  PRIMARY KEY (clinic_id, screening_id),
  FOREIGN KEY (clinic_id, screening_id) REFERENCES screenings ON DELETE CASCADE,
  FOREIGN KEY (clinic_id, patient_id) REFERENCES patients,
  FOREIGN KEY (clinic_id, recorded_by) REFERENCES memberships
);

DO $$ DECLARE name text; BEGIN
  FOREACH name IN ARRAY ARRAY['devices', 'patients', 'screenings', 'screening_images', 'ai_results', 'doctor_reviews', 'consents'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', name);
    EXECUTE format('CREATE POLICY own_clinic ON %I USING (clinic_id = current_clinic()) WITH CHECK (clinic_id = current_clinic())', name);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE (retired_at) ON devices TO veya_app;
GRANT SELECT, INSERT, DELETE, UPDATE (deleted_at) ON patients TO veya_app;
GRANT SELECT, INSERT, DELETE, UPDATE (status, problem, needs_doctor, dr, glaucoma, cataract, result, main_photo, analysis_ms, finished_at, deleted_at)
  ON screenings TO veya_app;
GRANT SELECT, INSERT ON screening_images, ai_results, doctor_reviews, consents TO veya_app;

-- For the daily clean-up: screenings deleted long ago, and uploads that were never finished.
CREATE FUNCTION screenings_to_remove(keep_days integer) RETURNS TABLE (clinic_id uuid, id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = veya, pg_temp
  AS $$ SELECT s.clinic_id, s.id FROM screenings s
        WHERE s.deleted_at < now() - make_interval(days => keep_days)
           OR (s.status = 'uploading' AND s.created_at < now() - make_interval(days => keep_days)) LIMIT 500 $$;
REVOKE ALL ON FUNCTION screenings_to_remove FROM PUBLIC;
GRANT EXECUTE ON FUNCTION screenings_to_remove TO veya_app;
