create or replace function private.kamereoru_ta_launch(
 p_launch uuid,p_play uuid,p_ranked boolean,p_hash bytea,
 p_family text,p_game_version text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare r private.kamereoru_ta_launches%rowtype; st private.kamereoru_ta_starts%rowtype;
begin
 if p_family is null or p_family not in ('red','green','blue','all') or p_game_version is null then
  raise exception using errcode='KM422',message='bad_launch'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_launch::text,0));
 if p_ranked then
  select * into st from private.kamereoru_ta_starts where play_id=p_play for update;
  if not found or st.status='abandoned' or st.launch_id is distinct from p_launch
    or st.secret_hash is distinct from p_hash or st.family is distinct from p_family
    or st.game_version is distinct from p_game_version then
   raise exception using errcode='KM403',message='unregistered_start';
  end if;
 elsif p_play is not null or p_hash is not null then
  raise exception using errcode='KM422',message='anonymous_with_play_id';
 end if;
 select * into r from private.kamereoru_ta_launches where launch_id=p_launch;
 if found then
  if r.play_id is distinct from p_play or r.ranked<>p_ranked or r.family<>p_family or
   r.game_version<>p_game_version then raise exception using errcode='KM409',message='launch_conflict';end if;
  return pg_catalog.jsonb_build_object('launchId',p_launch,'counted',true);
 end if;
 -- Before the first release, guests cannot create a count. Once opened,
 -- disabling new ranked reservations must not drop queued anonymous launches.
 if not p_ranked and not (select guest_launches_opened from private.kamereoru_ta_config where id=1) then
  raise exception using errcode='KM503',message='time_attack_not_enabled';
 end if;
 if p_ranked then
  update private.kamereoru_ta_starts set status='launched' where play_id=p_play;
 end if;
 insert into private.kamereoru_ta_launches(launch_id,play_id,ranked,family,game_version)
 values(p_launch,p_play,p_ranked,p_family,p_game_version);
 return pg_catalog.jsonb_build_object('launchId',p_launch,'counted',true);
end $$;

