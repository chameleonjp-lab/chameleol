create or replace function private.kamereoru_launch(
  p_launch_id uuid,
  p_ranked boolean,
  p_play_id uuid,
  p_secret_hash bytea,
  p_game_version text
) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  s private.kamereoru_starts;
  existing private.kamereoru_launches;
begin
  if p_ranked then
    select * into s from private.kamereoru_starts where play_id = p_play_id for update;
    if not found or p_secret_hash is null or s.secret_hash <> p_secret_hash then
      raise exception using errcode = 'KM403', message = 'forbidden';
    end if;
    if s.status = 'abandoned' then
      raise exception using errcode = 'KM409', message = 'start_abandoned';
    end if;
    if s.launch_id <> p_launch_id then
      raise exception using errcode = 'KM409', message = 'launch_conflict';
    end if;
  elsif p_play_id is not null then
    raise exception using errcode = 'KM422', message = 'unranked_with_play';
  end if;
  insert into private.kamereoru_launches (launch_id, ranked, play_id, game_version)
  values (p_launch_id, p_ranked, case when p_ranked then p_play_id end, p_game_version)
  on conflict (launch_id) do nothing;
  if found then
    if p_ranked then
      update private.kamereoru_starts set status = 'launched', launched_at = now() where play_id = p_play_id and status <> 'launched';
    end if;
    return jsonb_build_object('counted', true);
  end if;
  select * into existing from private.kamereoru_launches where launch_id = p_launch_id;
  if existing.ranked <> p_ranked or existing.play_id is distinct from (case when p_ranked then p_play_id end) then
    raise exception using errcode = 'KM409', message = 'launch_conflict';
  end if;
  return jsonb_build_object('counted', false);
end $$;

