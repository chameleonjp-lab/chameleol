-- Minimal schemas with exact legacy launch-function bodies loaded separately.
DO $fixture$ BEGIN
 IF current_database()<>'kamereoru_batch_fixture' OR inet_server_addr() IS NOT NULL OR
   current_setting('server_version_num')::int/10000<>17
 THEN RAISE EXCEPTION 'disposable local PostgreSQL 17 fixture only'; END IF;
 IF EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='private') THEN
   RAISE EXCEPTION 'fixture database is not fresh';
 END IF;
END $fixture$;
CREATE SCHEMA private;
CREATE TABLE private.kamereoru_starts (
 play_id uuid PRIMARY KEY, launch_id uuid NOT NULL, secret_hash bytea NOT NULL,status text NOT NULL,
 launched_at timestamptz
);
CREATE TABLE private.kamereoru_launches (
 launch_id uuid PRIMARY KEY, ranked boolean NOT NULL, play_id uuid,game_version text NOT NULL,
 received_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE private.kamereoru_ta_starts (
 play_id uuid PRIMARY KEY, launch_id uuid NOT NULL, secret_hash bytea NOT NULL,status text NOT NULL,
 game_version text NOT NULL,family text NOT NULL
);
CREATE TABLE private.kamereoru_ta_launches (
 launch_id uuid PRIMARY KEY, ranked boolean NOT NULL, play_id uuid,game_version text NOT NULL,
 family text NOT NULL, started_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE private.kamereoru_ta_config (id integer PRIMARY KEY,guest_launches_opened boolean NOT NULL);
INSERT INTO private.kamereoru_ta_config VALUES(1,true);
