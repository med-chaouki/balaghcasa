CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE arrondissements (
  id serial PRIMARY KEY,
  osm_id bigint UNIQUE NOT NULL,
  name_fr text,
  name_ar text,
  geom geometry(MultiPolygon, 4326) NOT NULL
);

CREATE TABLE users (
  id serial PRIMARY KEY,
  email text UNIQUE NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'citizen'
    CHECK (role IN ('citizen', 'agent', 'admin')),
  arrondissement_id integer REFERENCES arrondissements(id),
  CONSTRAINT users_agent_arrondissement_check
    CHECK (role <> 'agent' OR arrondissement_id IS NOT NULL)
);

CREATE TABLE categories (
  id serial PRIMARY KEY,
  code text UNIQUE NOT NULL,
  name_fr text NOT NULL,
  name_ar text NOT NULL
);

CREATE TABLE reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_uuid uuid UNIQUE NOT NULL,
  user_id integer NOT NULL REFERENCES users(id),
  category_id integer NOT NULL REFERENCES categories(id),
  arrondissement_id integer NOT NULL REFERENCES arrondissements(id),
  description text,
  photo_url text,
  photo_approved boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'acknowledged', 'in_progress', 'resolved', 'rejected', 'duplicate')),
  duplicate_of uuid REFERENCES reports(id),
  is_demo boolean NOT NULL DEFAULT false,
  geom geometry(Point, 4326) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE report_history (
  id bigserial PRIMARY KEY,
  report_id uuid NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  actor_id integer REFERENCES users(id),
  old_status text,
  new_status text NOT NULL,
  note text,
  at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_arrondissements_geom
  ON arrondissements USING GIST (geom);

CREATE INDEX idx_reports_geom
  ON reports USING GIST (geom);

CREATE INDEX idx_reports_geom_geog
  ON reports USING GIST ((geom::geography));

CREATE INDEX idx_reports_arrondissement_status
  ON reports (arrondissement_id, status);
