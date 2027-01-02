-- Comparison mode for the pilot: the doctor writes down what he sees before the AI's answer is shown to him.
-- The mode is copied into every new screening, so switching it off never opens the answers of the old ones.
ALTER TABLE clinics ADD COLUMN blind_review boolean NOT NULL DEFAULT false;
ALTER TABLE screenings ADD COLUMN blind boolean NOT NULL DEFAULT false;
ALTER TABLE doctor_reviews ADD COLUMN ai_hidden boolean NOT NULL DEFAULT false; -- this doctor had not seen the AI's answer yet

GRANT UPDATE (blind_review) ON clinics TO veya_app;
