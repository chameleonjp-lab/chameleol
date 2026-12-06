-- Private preparatory migration only; requires the isolated incremental candidate.
BEGIN;
DO $check$
BEGIN
  IF to_regprocedure('private.kamereoru_incremental_anon_launch_candidate(text,uuid,bigint,bigint,jsonb,text,integer)') IS NULL THEN
    RAISE EXCEPTION 'Expected incremental intake';
  END IF;
END
$check$;
CREATE TABLE private.kamereoru_batch_request_attempts_candidate (
 bucket text PRIMARY KEY,
 window_start timestamptz NOT NULL,
 hits integer NOT NULL CHECK (hits BETWEEN 1 AND 300)
);
ALTER TABLE private.kamereoru_batch_request_attempts_candidate ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.kamereoru_batch_request_attempts_candidate FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.kamereoru_bounded_anon_launch_candidate(p_scope text,p_producer uuid,p_from bigint,p_total bigint,
 p_launches jsonb,p_bucket text,p_event_limit integer,p_attempt_limit integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' SET lock_timeout='100ms' AS $fn$
DECLARE
 v_at timestamptz:=pg_catalog.date_bin(interval '10 minutes',statement_timestamp(),timestamptz '2000-01-01 00:00:00+00');
 v_retry integer:=greatest(1,ceil(extract(epoch from v_at+interval '10 minutes'-statement_timestamp()))::integer);
 v_hits integer;
BEGIN
 IF p_scope IS NULL OR p_scope NOT IN ('chameleol','chameleol_time_attack') OR
    p_bucket IS NULL OR p_bucket !~ (CASE WHEN p_scope='chameleol' THEN '^launch:[0-9a-f]{32}$' ELSE '^ta:launch:[0-9a-f]{32}$' END) OR
    p_event_limit IS NULL OR p_event_limit NOT BETWEEN 1 AND 300 OR
    p_attempt_limit IS NULL OR p_attempt_limit NOT BETWEEN 1 AND 300 THEN
   RETURN jsonb_build_object('status','invalid');
 END IF;
 -- One row per scope/authoritative ingress bucket, never a row per request.
 -- Do not roll a row backward even if DB statement start time can predate a concurrent rollover.
 INSERT INTO private.kamereoru_batch_request_attempts_candidate(bucket,window_start,hits) VALUES(p_bucket,v_at,1)
 ON CONFLICT (bucket) DO UPDATE SET
   window_start=EXCLUDED.window_start,
   hits=CASE WHEN private.kamereoru_batch_request_attempts_candidate.window_start<EXCLUDED.window_start THEN 1
             ELSE private.kamereoru_batch_request_attempts_candidate.hits+1 END
 WHERE private.kamereoru_batch_request_attempts_candidate.window_start<EXCLUDED.window_start
    OR (private.kamereoru_batch_request_attempts_candidate.window_start=EXCLUDED.window_start
        AND private.kamereoru_batch_request_attempts_candidate.hits<p_attempt_limit)
 RETURNING hits INTO v_hits;
 IF v_hits IS NULL THEN RETURN jsonb_build_object('status','retry','retryAfterSeconds',v_retry); END IF;
 RETURN private.kamereoru_incremental_anon_launch_candidate(p_scope,p_producer,p_from,p_total,p_launches,p_bucket,p_event_limit);
EXCEPTION WHEN lock_not_available OR serialization_failure OR deadlock_detected THEN
 RETURN jsonb_build_object('status','retry','retryAfterSeconds',2);
END
$fn$;
REVOKE ALL ON FUNCTION private.kamereoru_bounded_anon_launch_candidate(text,uuid,bigint,bigint,jsonb,text,integer,integer)
 FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
