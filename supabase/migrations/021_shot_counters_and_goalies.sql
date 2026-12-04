begin;

-- Counter identity belongs to the staffed door; user_id remains the event's author.
create table public.shot_counters (
 team_id uuid not null, match_id text not null, counter_no int not null check(counter_no in (1,2)),
 user_id uuid, device_id uuid, primary key(team_id,match_id,counter_no),
 foreign key(team_id,match_id) references public.shot_sessions(team_id,match_id)
);
alter table public.shot_counters enable row level security;
alter table public.shot_devices add column counter_no int check(counter_no in (1,2));
alter table public.shot_sessions add column seal_device uuid;
alter table public.shot_sessions add column seal_action text;
alter table public.shot_sessions add column single_counter int not null default 1 check(single_counter in (1,2));
create table public.shot_goalie_stints (
 id uuid primary key, team_id uuid not null, match_id text not null, period int not null check(period between 1 and 4),
 defending_side text not null check(defending_side in ('home','away')),
 label text not null check(length(trim(label)) between 1 and 80), empty_net boolean not null default false,
 active boolean not null default true, created_at timestamptz not null default now(),
 foreign key(team_id,match_id) references public.shot_sessions(team_id,match_id)
);
create unique index shot_one_current_goalie on public.shot_goalie_stints(team_id,match_id,period,defending_side) where active;
alter table public.shot_events add column counter_no int check(counter_no in (1,2));
alter table public.shot_events add column goalie_id uuid references public.shot_goalie_stints(id);
alter table public.shot_results add column goalie_results jsonb not null default '[]';
create table public.shot_result_history (
 id bigint generated always as identity primary key, team_id uuid not null, match_id text not null,
 period int not null, actor uuid not null, result jsonb not null, created_at timestamptz not null default now(),
 foreign key(team_id,match_id) references public.shot_sessions(team_id,match_id)
);
alter table public.shot_goalie_stints enable row level security;
alter table public.shot_result_history enable row level security;
-- Existing ambiguous/admin events stay visibly unassigned; never silently drop history.
update public.shot_events e set counter_no=(
 select case min(a.role) when 'Båsdörr 1' then 1 else 2 end from public.profiles p
 join public.assignments a on a.team_id=p.team_id and a.family_id=p.family_id
 where p.team_id=e.team_id and p.id=e.user_id and a.match_id=e.match_id and a.role in ('Båsdörr 1','Båsdörr 2')
 having count(*)=1
);
insert into public.shot_counters(team_id,match_id,counter_no)
 select s.team_id,s.match_id,n from public.shot_sessions s cross join generate_series(1,2) n;
-- Preserve old confirmations as audit history. They need review under the new model.
insert into public.shot_result_history(team_id,match_id,period,actor,result)
 select team_id,match_id,period,confirmed_by,to_jsonb(r) from public.shot_results r;
delete from public.shot_results;
update public.shot_sessions set seal_token=null,seal_period=null,revision=revision+1;

create function public.shot_counter_allowed(t uuid,m text,c int) returns boolean
language sql stable security definer set search_path='' as $$
 select c in (1,2) and exists(select 1 from public.profiles p where p.team_id=t and p.id=auth.uid() and p.approved
 and (p.role='ADMIN' or exists(select 1 from public.assignments a where a.team_id=t and a.match_id=m and a.family_id=p.family_id
 and a.role=case c when 1 then 'Båsdörr 1' else 'Båsdörr 2' end)));
$$;
revoke all on function public.shot_counter_allowed(uuid,text,int) from public,anon;
grant execute on function public.shot_counter_allowed(uuid,text,int) to authenticated;

create or replace function public.shot_command(t uuid,m text,command jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare
 s public.shot_sessions; e public.shot_events; target public.shot_events; counter public.shot_counters;
 actor uuid:=auth.uid(); device uuid:=(command->>'device_id')::uuid;
 kind text:=command->>'kind'; c int:=(command->>'counter_no')::int; p int:=(command->>'period')::int;
 side text:=command->>'side'; goalie uuid; item jsonb; home_sum int:=0; away_sum int:=0;
 seen text[]:='{}'; item_key text; label_value text;
begin
 if not public.can_count_shots(t,m) then raise exception 'Ingen behörighet'; end if;
 insert into public.shot_sessions(team_id,match_id) values(t,m) on conflict do nothing;
 select * into s from public.shot_sessions where team_id=t and match_id=m for update;
 insert into public.shot_counters(team_id,match_id,counter_no) values(t,m,1),(t,m,2) on conflict do nothing;
 if kind='init' then
  insert into public.shot_devices(team_id,match_id,device_id,user_id) values(t,m,device,actor) on conflict do nothing;
  if not exists(select 1 from public.shot_devices where team_id=t and match_id=m and device_id=device and user_id=actor) then raise exception 'Ogiltig enhet'; end if;
  return;
 end if;
 if not exists(select 1 from public.shot_devices where team_id=t and match_id=m and device_id=device and user_id=actor) then raise exception 'Öppna räknaren online först'; end if;
 if kind='event' then
  select * into e from public.shot_events where id=(command->>'id')::uuid;
  if found then
   if e.team_id=t and e.match_id=m and e.user_id=actor and e.period=p and e.side=side
    and e.counter_no is not distinct from c and e.goalie_id is not distinct from (command->>'goalie_id')::uuid
    and e.undo_id is not distinct from (command->>'undo_id')::uuid then return; end if;
   raise exception 'Händelse-ID används redan';
  end if;
  select * into counter from public.shot_counters where team_id=t and match_id=m and counter_no=c;
  if not public.shot_counter_allowed(t,m,c) or counter.device_id is distinct from device or counter.user_id is distinct from actor then raise exception 'En annan mobil använder båsdörrens räknare. Dina osynkroniserade skott finns kvar lokalt.'; end if;
  if exists(select 1 from public.shot_devices where team_id=t and match_id=m and device_id=device and ack=s.seal_token) then raise exception 'Räkningen är pausad för synkronisering'; end if;
  if command->>'undo_id' is not null then
   select * into target from public.shot_events where id=(command->>'undo_id')::uuid;
   if not found or target.team_id<>t or target.match_id<>m or target.counter_no is distinct from c or target.period<>p or target.side<>side or target.undo_id is not null then raise exception 'Du kan bara ångra båsdörrens egna skott'; end if;
   goalie:=target.goalie_id;
   if goalie is distinct from (command->>'goalie_id')::uuid then raise exception 'Ångringen måste följa det ursprungliga skottet'; end if;
  else
   if (s.mode='single' and c<>s.single_counter) or (s.mode='split' and c<>(case side when 'home' then 1 else 2 end)) then raise exception 'Det laget räknas av den andra båsdörren'; end if;
   select id into goalie from public.shot_goalie_stints where team_id=t and match_id=m and active and period<=p and defending_side=case side when 'home' then 'away' else 'home' end order by period desc limit 1;
   if goalie is distinct from (command->>'goalie_id')::uuid then raise exception 'Målvakten har ändrats. Kontrollera målvakten innan du fortsätter.'; end if;
  end if;
  insert into public.shot_events(id,team_id,match_id,user_id,period,side,undo_id,counter_no,goalie_id)
   values((command->>'id')::uuid,t,m,actor,p,side,(command->>'undo_id')::uuid,c,goalie);
  delete from public.shot_results where team_id=t and match_id=m and period=p;
 elsif kind='seal' then
  if s.seal_token is not null then raise exception 'Synkronisering pågår redan'; end if;
  if p is null or p not between 1 and 4 then raise exception 'Ogiltig period'; end if;
  update public.shot_sessions set seal_token=gen_random_uuid(),seal_period=p,seal_device=device,seal_action=command->>'action' where team_id=t and match_id=m;
 elsif kind='cancel_seal' then
  update public.shot_sessions set seal_token=null,seal_period=null where team_id=t and match_id=m;
 elsif kind='ack' then
  if s.seal_token is null or s.seal_token is distinct from (command->>'token')::uuid then raise exception 'Förberedelsen har ändrats'; end if;
  update public.shot_devices set ack=s.seal_token where team_id=t and match_id=m and device_id=device and user_id=actor;
 elsif kind='claim' then
  if c is null or not public.shot_counter_allowed(t,m,c) then raise exception 'Du är inte tilldelad den båsdörren'; end if;
  select * into counter from public.shot_counters where team_id=t and match_id=m and counter_no=c;
  if counter.device_id=device and counter.user_id=actor then return; end if;
  if s.seal_token is not null or counter.device_id is not null or exists(select 1 from public.shot_counters where team_id=t and match_id=m and device_id=device) then
   if s.seal_token is null or s.seal_device is distinct from device or s.seal_action is distinct from kind or exists(select 1 from public.shot_devices where team_id=t and match_id=m and counter_no is not null and ack is distinct from s.seal_token) then raise exception 'Den aktiva mobilen måste synkronisera före övertagandet'; end if;
   if s.revision is distinct from (command->>'revision')::bigint then raise exception 'Räknaren har ändrats. Försök igen.'; end if;
  end if;
  update public.shot_devices set counter_no=null where team_id=t and match_id=m and (counter_no=c or device_id=device);
  update public.shot_counters set user_id=null,device_id=null where team_id=t and match_id=m and device_id=device;
  update public.shot_counters set user_id=actor,device_id=device where team_id=t and match_id=m and counter_no=c;
  update public.shot_devices set counter_no=c where team_id=t and match_id=m and device_id=device;
  update public.shot_sessions set seal_token=null,seal_period=null where team_id=t and match_id=m;
 elsif kind in ('configure','goalie','confirm') then
  if s.seal_token is null or s.seal_device is distinct from device or s.seal_action is distinct from kind or s.seal_period is distinct from p or exists(select 1 from public.shot_devices where team_id=t and match_id=m and counter_no is not null and ack is distinct from s.seal_token) then raise exception 'Alla aktiva räknare måste synkroniseras först'; end if;
  if s.revision is distinct from (command->>'revision')::bigint then raise exception 'Nya uppgifter har tillkommit. Kontrollera och försök igen.'; end if;
  if kind='configure' then
   update public.shot_sessions set mode=command->>'mode',single_counter=(command->>'single_counter')::int where team_id=t and match_id=m;
   delete from public.shot_results where team_id=t and match_id=m;
  elsif kind='goalie' then
   if side is null or side not in ('home','away') then raise exception 'Välj målvaktens lag'; end if;
   update public.shot_goalie_stints set active=false where team_id=t and match_id=m and period=p and defending_side=side and active;
   insert into public.shot_goalie_stints(id,team_id,match_id,period,defending_side,label,empty_net)
    values(gen_random_uuid(),t,m,p,side,case when coalesce((command->>'empty_net')::boolean,false) then 'Tom bur' else trim(command->>'label') end,coalesce((command->>'empty_net')::boolean,false));
  elsif kind='confirm' then
   if jsonb_typeof(command->'goalie_results') is distinct from 'array' then raise exception 'Kontrollera målvaktsfördelningen'; end if;
   for item in select value from jsonb_array_elements(command->'goalie_results') loop
    if item->>'defending_side' is null or item->>'defending_side' not in ('home','away') or item->>'shots' is null or (item->>'shots')::int<0 then raise exception 'Ogiltigt målvaktsresultat'; end if;
    item_key:=(item->>'defending_side')||':'||coalesce(item->>'goalie_id','unassigned');
    if item_key=any(seen) then raise exception 'Målvakten förekommer flera gånger'; end if;
    seen:=array_append(seen,item_key);
    if item->>'goalie_id' is not null and not exists(select 1 from public.shot_goalie_stints where id=(item->>'goalie_id')::uuid and team_id=t and match_id=m and period<=p and defending_side=item->>'defending_side') then raise exception 'Målvakten hör inte till laget och perioden'; end if;
    if item->>'defending_side'='home' then home_sum:=home_sum+(item->>'shots')::int; else away_sum:=away_sum+(item->>'shots')::int; end if;
   end loop;
   if home_sum is distinct from (command->>'away')::int or away_sum is distinct from (command->>'home')::int then raise exception 'Skotten mot målvakterna måste motsvara motståndarnas skott'; end if;
   insert into public.shot_results(team_id,match_id,period,home,away,confirmed_by,goalie_results) values(t,m,p,(command->>'home')::int,(command->>'away')::int,actor,command->'goalie_results')
    on conflict(team_id,match_id,period) do update set home=excluded.home,away=excluded.away,confirmed_by=actor,goalie_results=excluded.goalie_results;
   insert into public.shot_result_history(team_id,match_id,period,actor,result) values(t,m,p,actor,command);
  end if;
  -- A keeper switch does not alter earlier shots or confirmed periods.
  update public.shot_sessions set seal_token=null,seal_period=null where team_id=t and match_id=m;
 else raise exception 'Okänt kommando'; end if;
 update public.shot_sessions set revision=revision+1 where team_id=t and match_id=m;
end;
$$;

create or replace function public.shot_snapshot(t uuid,m text) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object(
 'session',to_jsonb(s),
 'eligible_counters',(select coalesce(jsonb_agg(n),'[]') from generate_series(1,2) n where public.shot_counter_allowed(t,m,n)),
 'counters',(select coalesce(jsonb_agg(c order by counter_no),'[]') from public.shot_counters c where c.team_id=t and c.match_id=m),
 'devices',(select coalesce(jsonb_agg(jsonb_build_object('device_id',d.device_id,'ack',d.ack,'counter_no',d.counter_no)),'[]') from public.shot_devices d where d.team_id=t and d.match_id=m),
 'goalies',(select coalesce(jsonb_agg(g order by created_at,id),'[]') from public.shot_goalie_stints g where g.team_id=t and g.match_id=m),
 'events',(select coalesce(jsonb_agg(e order by created_at,id),'[]') from public.shot_events e where e.team_id=t and e.match_id=m),
 'results',(select coalesce(jsonb_agg(r order by period),'[]') from public.shot_results r where r.team_id=t and r.match_id=m))
 from public.shot_sessions s where s.team_id=t and s.match_id=m and public.can_count_shots(t,m);
$$;
commit;
