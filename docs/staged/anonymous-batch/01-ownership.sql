-- Staging only. No public RPC or grant. Named START and result authorization are untouched.
-- Prerequisites: exact normal/TA dedicated functions and existing role verified before any install.
BEGIN;
-- Native writer bodies and rate windows must match the pinned legacy definitions.
DO $prereq$
BEGIN
 IF pg_catalog.to_regclass('private.kamereoru_rate') IS NULL
    OR (SELECT pg_catalog.md5(prosrc) FROM pg_catalog.pg_proc
         WHERE oid=pg_catalog.to_regprocedure('private.kamereoru_launch(uuid,boolean,uuid,bytea,text)')) IS DISTINCT FROM 'c476117b5ed7a9cfbca5448a614c94b1'
    OR (SELECT pg_catalog.md5(prosrc) FROM pg_catalog.pg_proc
         WHERE oid=pg_catalog.to_regprocedure('private.kamereoru_ta_launch(uuid,uuid,boolean,bytea,text,text)')) IS DISTINCT FROM 'd7c2d27bc9024e8847556fa2f8de75a1'
    OR (SELECT pg_catalog.md5(prosrc) FROM pg_catalog.pg_proc
         WHERE oid=pg_catalog.to_regprocedure('private.kamereoru_rate_hit(text,interval,integer)')) IS DISTINCT FROM '472adcdd85ff9cc23f438a4872fc87f7'
 THEN
   RAISE EXCEPTION 'Unexpected legacy launch/rate definitions; keep rollout disabled';
 END IF;
END
$prereq$;

CREATE TABLE private.kamereoru_batch_control_v1 (
 scope text PRIMARY KEY CHECK(scope IN ('chameleol','chameleol_time_attack')),
 accepting boolean NOT NULL DEFAULT false, first_day date, minute_at timestamptz,
 slots integer NOT NULL DEFAULT 0 CHECK (slots BETWEEN 0 AND 120)
);
INSERT INTO private.kamereoru_batch_control_v1(scope) VALUES ('chameleol'),('chameleol_time_attack');
CREATE TABLE private.kamereoru_batch_cursor_v1 (
 producer uuid NOT NULL, scope text NOT NULL REFERENCES private.kamereoru_batch_control_v1(scope),
 accepted_through bigint NOT NULL CHECK(accepted_through BETWEEN 1 AND 2147483647),
 PRIMARY KEY (producer,scope)
);
CREATE TABLE private.kamereoru_batch_ownership_v1 (
 launch_id uuid PRIMARY KEY, scope text NOT NULL REFERENCES private.kamereoru_batch_control_v1(scope),
 game_version text NOT NULL, family text, play_day date NOT NULL,
 native_inserted boolean NOT NULL,
 CHECK((scope='chameleol' AND family IS NULL) OR (scope='chameleol_time_attack' AND family IN ('red','green','blue','all')))
);
CREATE INDEX kamereoru_batch_ownership_days_v1 ON private.kamereoru_batch_ownership_v1(scope,play_day) WHERE native_inserted;
CREATE TABLE private.kamereoru_batch_receipts_v1 (
 producer uuid NOT NULL, scope text NOT NULL REFERENCES private.kamereoru_batch_control_v1(scope),
 ordinal bigint NOT NULL CHECK(ordinal BETWEEN 1 AND 2147483647),
 launch_id uuid NOT NULL REFERENCES private.kamereoru_batch_ownership_v1(launch_id), PRIMARY KEY(producer,scope,ordinal)
);
ALTER TABLE private.kamereoru_batch_control_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.kamereoru_batch_cursor_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.kamereoru_batch_ownership_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.kamereoru_batch_receipts_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.kamereoru_batch_control_v1,private.kamereoru_batch_cursor_v1,
 private.kamereoru_batch_ownership_v1,private.kamereoru_batch_receipts_v1 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.kamereoru_set_launch_batch_v1(p_scope text,p_accepting boolean)
RETURNS boolean LANGUAGE plpgsql SET search_path='' SET lock_timeout='100ms' AS $fn$
BEGIN
 IF p_scope NOT IN ('chameleol','chameleol_time_attack') OR p_scope IS NULL OR p_accepting IS NULL OR
  NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('kamereoru-launch-batch-v1:'||p_scope,0)) THEN
  RETURN false;
 END IF;
 UPDATE private.kamereoru_batch_control_v1 SET accepting=p_accepting,
   first_day=CASE WHEN p_accepting THEN coalesce(first_day,(statement_timestamp() AT TIME ZONE 'Asia/Tokyo')::date) ELSE first_day END
 WHERE scope=p_scope;
 RETURN FOUND;
END;
$fn$;

CREATE FUNCTION private.kamereoru_launch_batch_v1(p_scope text,p_producer uuid,p_from bigint,p_total bigint,p_launches jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' SET lock_timeout='100ms' AS $fn$
DECLARE
 v_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
 v_today date := (statement_timestamp() AT TIME ZONE 'Asia/Tokyo')::date;
 v_ack jsonb := '[]'::jsonb;
 v_ctrl private.kamereoru_batch_control_v1%ROWTYPE;
 v_owner private.kamereoru_batch_ownership_v1%ROWTYPE;
 v_n integer;
 v_row record;
 v_uid uuid; v_existing_id uuid;
 v_version text; v_family text; v_day date;
 v_old bigint; v_cursor bigint; v_outside_slot bigint; v_outside_cutoff date;
 v_minute timestamptz; v_used integer; v_extra integer:=0;
 v_normal private.kamereoru_launches%ROWTYPE; v_ta private.kamereoru_ta_launches%ROWTYPE;
 v_result jsonb; v_native_inserted boolean;
BEGIN
 IF p_scope IS NULL OR p_scope NOT IN ('chameleol','chameleol_time_attack') OR p_producer IS NULL
  OR p_producer::text !~ v_uuid OR p_from IS NULL OR p_from NOT BETWEEN 1 AND 2147483647 OR
  p_total IS NULL OR p_total NOT BETWEEN 1 AND 2147483647 OR jsonb_typeof(p_launches) IS DISTINCT FROM 'array'
  OR octet_length(p_launches::text)>12000 THEN
  RETURN jsonb_build_object('status','invalid','code','bad_batch');
 END IF;
 v_n:=jsonb_array_length(p_launches);
 IF v_n NOT BETWEEN 1 AND 30 OR p_from+v_n-1>p_total THEN
  RETURN jsonb_build_object('status','invalid','code','bad_window');
 END IF;
 -- Whole request validated before any writes. Explicit field allowlist rejects any secret/name/play ID.
 FOR v_row IN SELECT v FROM jsonb_array_elements(p_launches) AS j(v) LOOP
  IF jsonb_typeof(v_row.v) IS DISTINCT FROM 'object' THEN RETURN jsonb_build_object('status','invalid','code','bad_receipt'); END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(v_row.v))<>(CASE WHEN p_scope='chameleol' THEN 3 ELSE 4 END)
    OR coalesce(v_row.v->>'launchId','') !~ v_uuid OR coalesce(v_row.v->>'gameVersion','') !~ '^[A-Za-z0-9_.+-]{1,64}$'
    OR jsonb_typeof(v_row.v->'gameVersion') IS DISTINCT FROM 'string'
    OR coalesce(v_row.v->>'playDay','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    OR (p_scope='chameleol' AND v_row.v?'family')
    OR (p_scope='chameleol_time_attack' AND coalesce(v_row.v->>'family','') NOT IN ('red','green','blue','all')) THEN
     RETURN jsonb_build_object('status','invalid','code','bad_receipt');
  END IF;
  v_day:=(v_row.v->>'playDay')::date;
  IF v_day>v_today THEN RETURN jsonb_build_object('status','invalid','code','future_day'); END IF;
 END LOOP;
 IF (SELECT count(DISTINCT v->>'launchId') FROM jsonb_array_elements(p_launches) AS j(v))<>v_n THEN
  RETURN jsonb_build_object('status','invalid','code','duplicate_id');
 END IF;
 IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('kamereoru-launch-batch-v1:'||p_scope,0)) THEN
  RETURN jsonb_build_object('status','retry','retryAfterSeconds',2);
 END IF;
 SELECT * INTO v_ctrl FROM private.kamereoru_batch_control_v1 WHERE scope=p_scope;
 SELECT coalesce((SELECT accepted_through FROM private.kamereoru_batch_cursor_v1
  WHERE producer=p_producer AND scope=p_scope),0) INTO v_old;
 IF p_from>v_old+1 THEN RETURN jsonb_build_object('status','retry','code','missing_prefix','acceptedThrough',v_old,'retryAfterSeconds',2); END IF;
 v_cursor:=v_old;
 v_minute:=greatest(date_trunc('minute',clock_timestamp()),v_ctrl.minute_at);
 v_used:=CASE WHEN v_ctrl.minute_at=v_minute THEN v_ctrl.slots ELSE 0 END;
 FOR v_row IN SELECT v,p_from+ordinality-1 AS seq FROM jsonb_array_elements(p_launches) WITH ORDINALITY AS j(v,ordinality)
 ORDER BY ordinality LOOP
  v_uid:=(v_row.v->>'launchId')::uuid;
  v_version:=v_row.v->>'gameVersion'; v_family:=v_row.v->>'family'; v_day:=(v_row.v->>'playDay')::date;
  SELECT * INTO v_owner FROM private.kamereoru_batch_ownership_v1 WHERE launch_id=v_uid;
  IF FOUND AND (v_owner.scope<>p_scope OR v_owner.play_day<>v_day OR v_owner.game_version<>v_version OR v_owner.family IS DISTINCT FROM v_family) THEN
   RAISE EXCEPTION USING ERRCODE='KM409',MESSAGE='receipt_conflict';
  END IF;
  IF v_row.seq<=v_old THEN
   SELECT launch_id INTO v_existing_id FROM private.kamereoru_batch_receipts_v1
    WHERE producer=p_producer AND scope=p_scope AND ordinal=v_row.seq;
   IF v_existing_id IS DISTINCT FROM v_uid THEN RAISE EXCEPTION USING ERRCODE='KM409',MESSAGE='receipt_conflict'; END IF;
  ELSE
   IF NOT v_ctrl.accepting OR v_used+v_extra>=120 THEN EXIT; END IF;
   IF v_day<v_ctrl.first_day THEN
    v_outside_slot:=v_row.seq; v_outside_cutoff:=v_ctrl.first_day;
    RAISE EXCEPTION USING ERRCODE='KM424',MESSAGE='day_outside_rollout';
   END IF;
   -- The TA legacy writer uses this same lock; the normal v1 writer instead
   -- relies on its unique index. Reusing exact dedicated insertion preserves same-mode dedupe.
   IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(v_uid::text,0)) THEN
    RAISE EXCEPTION USING ERRCODE='55P03',MESSAGE='launch_busy';
   END IF;
   SELECT * INTO v_owner FROM private.kamereoru_batch_ownership_v1 WHERE launch_id=v_uid;
   IF FOUND THEN
    IF v_owner.scope<>p_scope OR v_owner.play_day<>v_day OR v_owner.game_version<>v_version OR v_owner.family IS DISTINCT FROM v_family THEN
     RAISE EXCEPTION USING ERRCODE='KM409',MESSAGE='receipt_conflict';
    END IF;
   ELSE
    SELECT * INTO v_normal FROM private.kamereoru_launches WHERE launch_id=v_uid;
    SELECT * INTO v_ta FROM private.kamereoru_ta_launches WHERE launch_id=v_uid;
    IF p_scope='chameleol' THEN
     IF v_ta.launch_id IS NOT NULL OR (v_normal.launch_id IS NOT NULL AND (v_normal.ranked OR v_normal.game_version<>v_version)) THEN
      RAISE EXCEPTION USING ERRCODE='KM409',MESSAGE='legacy_mode_conflict';
     END IF;
     v_result:=private.kamereoru_launch(v_uid,false,NULL,NULL,v_version);
     v_native_inserted:=coalesce((v_result->>'counted')::boolean,false);
    ELSE
     IF v_normal.launch_id IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='KM409',MESSAGE='legacy_mode_conflict'; END IF;
     v_result:=private.kamereoru_ta_launch(v_uid,NULL,false,NULL,v_family,v_version);
     IF v_result->>'launchId' IS DISTINCT FROM v_uid::text OR v_result->>'counted' IS DISTINCT FROM 'true' THEN
      RAISE EXCEPTION USING ERRCODE='KM503',MESSAGE='unconfirmed_ta_launch';
     END IF;
     v_native_inserted:=v_ta.launch_id IS NULL;
    END IF;
    INSERT INTO private.kamereoru_batch_ownership_v1 VALUES(v_uid,p_scope,v_version,v_family,v_day,v_native_inserted);
   END IF;
   INSERT INTO private.kamereoru_batch_receipts_v1 VALUES(p_producer,p_scope,v_row.seq,v_uid);
   v_cursor:=v_row.seq; v_extra:=v_extra+1;
  END IF;
  -- counted=true expresses receipt acknowledgement, not "fresh insert".
  v_ack:=v_ack||jsonb_build_array(jsonb_build_object('launchId',v_uid,'seq',v_row.seq,'counted',true));
 END LOOP;
 IF v_extra>0 THEN
  INSERT INTO private.kamereoru_batch_cursor_v1 VALUES(p_producer,p_scope,v_cursor)
   ON CONFLICT(producer,scope) DO UPDATE SET accepted_through=excluded.accepted_through;
  UPDATE private.kamereoru_batch_control_v1 SET minute_at=v_minute,slots=v_used+v_extra WHERE scope=p_scope;
 END IF;
 IF jsonb_array_length(v_ack)=0 THEN
  RETURN jsonb_build_object('status',CASE WHEN v_ctrl.accepting THEN 'retry' ELSE 'disabled' END,'acceptedThrough',v_old,'retryAfterSeconds',60);
 END IF;
 RETURN jsonb_build_object('status','accepted','ok',true,'modeId',CASE WHEN p_scope='chameleol' THEN 'main' ELSE p_scope END,
  'acceptedThrough',p_from+jsonb_array_length(v_ack)-1,'acknowledged',v_ack,
  'retryAfterSeconds',CASE WHEN jsonb_array_length(v_ack)<v_n THEN 60 ELSE NULL END);
EXCEPTION WHEN lock_not_available OR serialization_failure OR deadlock_detected OR SQLSTATE 'KM503' THEN
 RETURN jsonb_build_object('status','retry','retryAfterSeconds',2);
WHEN SQLSTATE 'KM424' THEN
 RETURN jsonb_build_object('status','invalid','code','before_rollout',
  'acceptedThrough',v_old,'rejectedSlot',v_outside_slot,'firstPlayDay',v_outside_cutoff);
WHEN SQLSTATE 'KM409' THEN RETURN jsonb_build_object('status','conflict','code','receipt_conflict');
WHEN SQLSTATE 'KM403' OR SQLSTATE 'KM422' OR datetime_field_overflow OR invalid_datetime_format THEN
 RETURN jsonb_build_object('status','invalid','code','bad_receipt');
END;
$fn$;
REVOKE ALL ON FUNCTION private.kamereoru_set_launch_batch_v1(text,boolean),
 private.kamereoru_launch_batch_v1(text,uuid,bigint,bigint,jsonb) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
