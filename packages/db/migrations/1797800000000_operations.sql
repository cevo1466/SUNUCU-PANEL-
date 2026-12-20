-- Up Migration
CREATE TABLE panel_jobs (
 id SERIAL PRIMARY KEY, domain_id integer NOT NULL, domain_name text NOT NULL,
 actor integer NOT NULL, task text NOT NULL CHECK(task IN ('snapshot','verify','remote')),
 archive text, state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','ok','partial','failed')),
 created_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz, detail text
);
CREATE UNIQUE INDEX active_domain_job ON panel_jobs(domain_id) WHERE state IN ('queued','running');
CREATE TABLE panel_activity (
 id bigserial PRIMARY KEY, actor integer, action text NOT NULL, domain_id integer,
 status integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE dns_change_history (
 id bigserial PRIMARY KEY, domain_id integer NOT NULL, zone_id text NOT NULL, previous_records jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE panel_trash (
 id uuid PRIMARY KEY, domain_id integer NOT NULL, domain_name text NOT NULL,
 kind text NOT NULL CHECK (kind IN ('file','domain')), item text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), state text NOT NULL DEFAULT 'ready'
);
CREATE TABLE remote_backups (
 id serial PRIMARY KEY, domain_id integer NOT NULL, archive text NOT NULL,
 object_key text NOT NULL UNIQUE, digest text NOT NULL, verified_at timestamptz NOT NULL DEFAULT now()
);
-- Down Migration
DROP TABLE remote_backups, panel_trash, dns_change_history, panel_activity, panel_jobs;
