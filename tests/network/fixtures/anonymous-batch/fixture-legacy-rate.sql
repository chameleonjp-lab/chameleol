create table if not exists private.kamereoru_rate (
  bucket text not null,
  window_start timestamptz not null,
  hits int not null default 0,
  primary key (bucket, window_start)
);
create or replace function private.kamereoru_rate_hit(p_bucket text, p_window interval, p_limit int) returns boolean
language plpgsql
set search_path = ''
as $$
declare
  w timestamptz := date_bin(p_window, now(), timestamptz '2000-01-01 00:00:00+00');
  n int;
begin
  insert into private.kamereoru_rate (bucket, window_start, hits) values (p_bucket, w, 1)
  on conflict (bucket, window_start) do update set hits = private.kamereoru_rate.hits + 1
  returning hits into n;
  if random() < 0.01 then
    delete from private.kamereoru_rate where window_start < now() - interval '1 day';
  end if;
  return n <= p_limit;
end $$;
