-- Isolated candidate only. Same scope advisory lock, legacy bucket and deadline.
-- Request-attempt limiting is separate and must be established before any wiring.
BEGIN;
CREATE FUNCTION private.kamereoru_incremental_anon_launch_candidate(
 p_scope text,p_producer uuid,p_from bigint,p_total bigint,p_launches jsonb,p_bucket text,p_limit integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' SET lock_timeout='100ms' AS $fn$
DECLARE
 v_size integer;
 v_at timestamptz:=pg_catalog.date_bin(interval '10 minutes',statement_timestamp(),timestamptz '2000-01-01 00:00:00+00');
 v_retry integer:=greatest(1,ceil(extract(epoch from v_at+interval '10 minutes'-statement_timestamp()))::integer);
 v_old bigint;
 v_known integer;
 v_fit integer;
 v_hits integer;
 v_delta integer;
 v_accepting boolean;
 v_sent jsonb;
 v_res jsonb;
BEGIN
 IF p_scope IS NULL OR p_scope NOT IN ('chameleol','chameleol_time_attack') OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 300 OR
    p_bucket IS NULL OR p_bucket !~ (CASE WHEN p_scope='chameleol' THEN '^launch:[0-9a-f]{32}$' ELSE '^ta:launch:[0-9a-f]{32}$' END) OR
    jsonb_typeof(p_launches) IS DISTINCT FROM 'array' OR octet_length(p_launches::text)>12000 THEN
   RETURN jsonb_build_object('status','invalid');
 END IF;
 v_size:=jsonb_array_length(p_launches);
 IF v_size NOT BETWEEN 1 AND 30 OR p_producer IS NULL OR p_from IS NULL OR p_total IS NULL OR
    p_from NOT BETWEEN 1 AND 2147483647 OR p_total NOT BETWEEN p_from AND 2147483647 OR p_from+v_size-1>p_total THEN
   RETURN jsonb_build_object('status','invalid');
 END IF;
 IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('kamereoru-launch-batch-v1:'||p_scope,0)) THEN
  RETURN jsonb_build_object('status','retry','retryAfterSeconds',2);
 END IF;
 SELECT coalesce((SELECT accepted_through FROM private.kamereoru_batch_cursor_v1
   WHERE producer=p_producer AND scope=p_scope),0) INTO v_old;
 IF p_from>v_old+1 THEN RETURN jsonb_build_object('status','retry','code','missing_prefix','acceptedThrough',v_old,'retryAfterSeconds',2); END IF;
 v_known:=least(v_size,greatest(0,v_old-p_from+1));
 -- Known-only replays still run the canonical identity checks, never need a rate row.
 IF v_known=v_size THEN RETURN private.kamereoru_launch_batch_v1(p_scope,p_producer,p_from,p_total,p_launches); END IF;
 SELECT accepting INTO v_accepting FROM private.kamereoru_batch_control_v1 WHERE scope=p_scope;
 IF NOT coalesce(v_accepting,false) THEN
   RETURN private.kamereoru_launch_batch_v1(p_scope,p_producer,p_from,p_total,p_launches);
 END IF;
 -- Exact previously charged legacy row; legacy traffic and new ordinal traffic serialize here.
 INSERT INTO private.kamereoru_rate(bucket,window_start,hits) VALUES (p_bucket,v_at,0) ON CONFLICT DO NOTHING;
 SELECT hits INTO STRICT v_hits FROM private.kamereoru_rate WHERE bucket=p_bucket AND window_start=v_at FOR UPDATE;
 v_fit:=least(v_size,v_known+greatest(0,p_limit-v_hits));
 IF v_fit=0 THEN RETURN jsonb_build_object('status','retry','acceptedThrough',v_old,'retryAfterSeconds',v_retry); END IF;
 SELECT jsonb_agg(r ORDER BY n) INTO v_sent
  FROM jsonb_array_elements(p_launches) WITH ORDINALITY AS a(r,n) WHERE n<=v_fit;
 v_res:=private.kamereoru_launch_batch_v1(p_scope,p_producer,p_from,p_total,v_sent);
 IF v_res->>'status'<>'accepted' THEN RETURN v_res; END IF;
 v_delta:=greatest(0,(v_res->>'acceptedThrough')::bigint-v_old);
 IF v_delta>v_fit-v_known THEN RAISE EXCEPTION 'inconsistent private admission result'; END IF;
 IF v_delta>0 THEN
   UPDATE private.kamereoru_rate SET hits=hits+v_delta WHERE bucket=p_bucket AND window_start=v_at;
 END IF;
 IF v_fit<v_size AND (v_res->>'acceptedThrough')::bigint=p_from+v_fit-1 THEN
   v_res:=v_res||jsonb_build_object('retryAfterSeconds',v_retry);
 END IF;
 RETURN v_res;
EXCEPTION WHEN lock_not_available OR serialization_failure OR deadlock_detected OR no_data_found THEN
 RETURN jsonb_build_object('status','retry','retryAfterSeconds',2);
END
$fn$;
REVOKE ALL ON FUNCTION private.kamereoru_incremental_anon_launch_candidate(text,uuid,bigint,bigint,jsonb,text,integer)
 FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
