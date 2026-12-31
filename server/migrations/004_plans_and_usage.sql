-- Which plan a clinic is on and how many analyses it used. There is no payment system: a plan is changed by hand.

CREATE TABLE plans (
  id               text PRIMARY KEY,
  monthly_analyses integer -- empty: no limit
);
INSERT INTO plans (id) VALUES ('pilot');

CREATE TABLE subscriptions (
  clinic_id  uuid PRIMARY KEY REFERENCES clinics,
  plan_id    text NOT NULL REFERENCES plans DEFAULT 'pilot',
  started_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO subscriptions (clinic_id) SELECT id FROM clinics;

CREATE TABLE usage_monthly (
  clinic_id uuid NOT NULL REFERENCES clinics,
  month     date NOT NULL,
  analyses  integer NOT NULL, -- photos the AI answered, also when it could not read them
  PRIMARY KEY (clinic_id, month)
);
INSERT INTO usage_monthly (clinic_id, month, analyses)
  SELECT clinic_id, date_trunc('month', created_at AT TIME ZONE 'Asia/Almaty')::date, count(*)
  FROM ai_results WHERE model <> 'browser-history' GROUP BY 1, 2;

ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_monthly ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_clinic ON subscriptions USING (clinic_id = current_clinic()) WITH CHECK (clinic_id = current_clinic());
CREATE POLICY own_clinic ON usage_monthly USING (clinic_id = current_clinic()) WITH CHECK (clinic_id = current_clinic());
GRANT SELECT ON plans TO veya_app;
GRANT SELECT, INSERT (clinic_id) ON subscriptions TO veya_app;
GRANT SELECT, INSERT, UPDATE ON usage_monthly TO veya_app;
