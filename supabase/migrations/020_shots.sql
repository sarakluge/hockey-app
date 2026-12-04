begin;
create function public.can_count_shots(t uuid, m text, u uuid default auth.uid()) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.profiles p where p.team_id=t and p.id=u and p.approved
 and (p.role='ADMIN' or exists(select 1 from public.assignments a where a.team_id=t and a.match_id=m and a.family_id=p.family_id and a.role in ('Båsdörr 1','Båsdörr 2'))));
$$;
create table public.shot_sessions (
 team_id uuid not null, match_id text not null, mode text not null default 'both' check(mode in ('both','split','single')),
 seal_token uuid, seal_period int, home_user uuid, away_user uuid, participants uuid[] not null default '{}', revision bigint not null default 0,
 primary key(team_id,match_id), foreign key(team_id,match_id) references public.matches(team_id,id)
);
create table public.shot_devices (
 team_id uuid not null, match_id text not null, device_id uuid not null, user_id uuid not null, ack uuid,
 primary key(team_id,match_id,device_id), foreign key(team_id,match_id) references public.shot_sessions(team_id,match_id)
);
alter table public.shot_devices enable row level security;
create table public.shot_events (
 id uuid primary key, team_id uuid not null, match_id text not null, user_id uuid not null,
 period int not null check(period between 1 and 4), side text not null check(side in ('home','away')),
 undo_id uuid unique references public.shot_events(id), created_at timestamptz not null default now(),
 foreign key(team_id,match_id) references public.shot_sessions(team_id,match_id)
);
create table public.shot_results (
 team_id uuid not null, match_id text not null, period int not null check(period between 1 and 4),
 home int not null check(home>=0), away int not null check(away>=0), confirmed_by uuid not null,
 primary key(team_id,match_id,period), foreign key(team_id,match_id) references public.shot_sessions(team_id,match_id)
);
alter table public.shot_sessions enable row level security;
alter table public.shot_events enable row level security;
alter table public.shot_results enable row level security;
create policy shot_read on public.shot_sessions for select to authenticated using(public.can_count_shots(team_id,match_id));
create policy shot_read on public.shot_events for select to authenticated using(public.can_count_shots(team_id,match_id));
create policy shot_read on public.shot_results for select to authenticated using(public.can_count_shots(team_id,match_id));
grant select on public.shot_sessions,public.shot_events,public.shot_results to authenticated;
-- All writes serialize on the session row; clients never write tables directly.
create function public.shot_command(t uuid,m text,command jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare s public.shot_sessions; e public.shot_events; target public.shot_events; actor uuid:=auth.uid(); kind text:=command->>'kind';
begin
 if not public.can_count_shots(t,m) then raise exception 'Ingen behörighet'; end if;
 insert into public.shot_sessions(team_id,match_id) values(t,m) on conflict do nothing;
 select * into s from public.shot_sessions where team_id=t and match_id=m for update;
 if kind='init' then
  insert into public.shot_devices(team_id,match_id,device_id,user_id) values(t,m,(command->>'device_id')::uuid,actor) on conflict do nothing;
  if not exists(select 1 from public.shot_devices where team_id=t and match_id=m and device_id=(command->>'device_id')::uuid and user_id=actor) then raise exception 'Ogiltig enhet'; end if;
  if not actor=any(s.participants) and exists(select 1 from public.profiles p join public.assignments a on a.team_id=p.team_id and a.family_id=p.family_id where p.team_id=t and p.id=actor and a.match_id=m and a.role in ('Båsdörr 1','Båsdörr 2')) then update public.shot_sessions set participants=array_append(participants,actor),revision=revision+1 where team_id=t and match_id=m; end if;
  return;
 end if;
 if kind='event' then
  select * into e from public.shot_events where id=(command->>'id')::uuid;
  if found then
   if e.team_id=t and e.match_id=m and e.user_id=actor and e.period=(command->>'period')::int and e.side=command->>'side' and e.undo_id is not distinct from (command->>'undo_id')::uuid then return; end if;
   raise exception 'Händelse-ID används redan';
  end if;
  if not exists(select 1 from public.shot_devices where team_id=t and match_id=m and device_id=(command->>'device_id')::uuid and user_id=actor) then raise exception 'Registrera enheten online först'; end if;
  if exists(select 1 from public.shot_devices where team_id=t and match_id=m and device_id=(command->>'device_id')::uuid and user_id=actor and ack=s.seal_token) then raise exception 'Perioden förbereds för fastställande'; end if;
  -- Undo is always allowed for one's own earlier shot, including after a mode change.
  if command->>'undo_id' is not null then
   select * into target from public.shot_events where id=(command->>'undo_id')::uuid;
   if not found or target.user_id<>actor or target.team_id<>t or target.match_id<>m or target.period<>(command->>'period')::int or target.side<>command->>'side' or target.undo_id is not null then raise exception 'Ogiltig ångring'; end if;
  elsif (s.mode='split' and actor is distinct from case when command->>'side'='home' then s.home_user else s.away_user end)
     or (s.mode='single' and actor is distinct from s.home_user) then raise exception 'Laget räknas av en annan person'; end if;
  insert into public.shot_events(id,team_id,match_id,user_id,period,side,undo_id)
   values((command->>'id')::uuid,t,m,actor,(command->>'period')::int,command->>'side',(command->>'undo_id')::uuid);
  update public.shot_sessions set participants=case when actor=any(participants) then participants else array_append(participants,actor) end where team_id=t and match_id=m;
  delete from public.shot_results where team_id=t and match_id=m and period=(command->>'period')::int;
 elsif kind='seal' then
  if s.seal_token is not null then raise exception 'Fastställande pågår redan'; end if;
  update public.shot_sessions set seal_token=gen_random_uuid(),seal_period=(command->>'period')::int where team_id=t and match_id=m;
 elsif kind='cancel_seal' then
  update public.shot_sessions set seal_token=null,seal_period=null where team_id=t and match_id=m;
 elsif kind='ack' then
  if s.seal_token is null or s.seal_token is distinct from (command->>'token')::uuid then raise exception 'Förberedelsen har ändrats'; end if;
  update public.shot_devices set ack=s.seal_token where team_id=t and match_id=m and device_id=(command->>'device_id')::uuid and user_id=actor;
 elsif kind='configure' then
  if s.seal_token is null or exists(select 1 from public.shot_devices where team_id=t and match_id=m and ack is distinct from s.seal_token) then raise exception 'Pausa och synkronisera alla enheter först'; end if;
  if s.revision is distinct from (command->>'revision')::bigint then raise exception 'Vyn har ändrats. Försök igen.'; end if;
  if command->>'mode' in ('single','split') and not public.can_count_shots(t,m,(command->>'home_user')::uuid) then raise exception 'Välj räknare för hemmalaget'; end if;
  if command->>'mode'='split' and (not public.can_count_shots(t,m,(command->>'away_user')::uuid) or command->>'home_user'=command->>'away_user') then raise exception 'Välj två olika räknare'; end if;
  update public.shot_sessions set seal_token=null,seal_period=null,mode=command->>'mode',home_user=(command->>'home_user')::uuid,away_user=(command->>'away_user')::uuid where team_id=t and match_id=m;
  delete from public.shot_results where team_id=t and match_id=m;
 elsif kind='confirm' then
  if s.seal_token is null or s.seal_period<>(command->>'period')::int or exists(select 1 from public.shot_devices where team_id=t and match_id=m and ack is distinct from s.seal_token) then raise exception 'Alla räknande enheter måste synkronisera och godkänna förberedelsen'; end if;
  if s.revision is distinct from (command->>'revision')::bigint then raise exception 'Nya skott har tillkommit. Kontrollera sammanställningen.'; end if;
  insert into public.shot_results values(t,m,(command->>'period')::int,(command->>'home')::int,(command->>'away')::int,actor)
   on conflict(team_id,match_id,period) do update set home=excluded.home,away=excluded.away,confirmed_by=actor;
   update public.shot_sessions set seal_token=null,seal_period=null where team_id=t and match_id=m;
 elsif kind<>'init' then raise exception 'Okänt kommando'; end if;
 update public.shot_sessions set revision=revision+1 where team_id=t and match_id=m;
end;
$$;
create function public.shot_roster(t uuid,m text) returns table(id uuid,name text)
language sql stable security definer set search_path='' as $$
 select p.id,coalesce(p.parent_name,p.email) from public.profiles p where p.team_id=t and public.can_count_shots(t,m) and public.can_count_shots(t,m,p.id);
$$;
revoke all on function public.can_count_shots(uuid,text,uuid),public.shot_command(uuid,text,jsonb),public.shot_roster(uuid,text) from public,anon;
grant execute on function public.can_count_shots(uuid,text,uuid),public.shot_command(uuid,text,jsonb),public.shot_roster(uuid,text) to authenticated;
create function public.shot_snapshot(t uuid,m text) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('session',to_jsonb(s),'devices',coalesce((select jsonb_agg(jsonb_build_object('device_id',d.device_id,'ack',d.ack)) from public.shot_devices d where d.team_id=t and d.match_id=m),'[]'::jsonb),'events',coalesce((select jsonb_agg(e) from public.shot_events e where e.team_id=t and e.match_id=m),'[]'::jsonb),'results',coalesce((select jsonb_agg(r) from public.shot_results r where r.team_id=t and r.match_id=m),'[]'::jsonb)) from public.shot_sessions s where s.team_id=t and s.match_id=m and public.can_count_shots(t,m);
$$;
revoke all on function public.shot_snapshot(uuid,text) from public,anon;
grant execute on function public.shot_snapshot(uuid,text) to authenticated;
-- Polling is also used on clients to recover missed websocket messages.
do $$ begin
 if exists(select 1 from pg_publication where pubname='supabase_realtime') then
  alter publication supabase_realtime add table public.shot_sessions;
 end if;
end $$;
commit;
