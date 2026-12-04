begin;
create function public.claim_open_shift(p_team_id uuid, p_match_id text, p_role text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_family uuid;
begin
  if not public.is_approved(p_team_id) then raise exception 'Godkänt konto krävs'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_team_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended(p_team_id::text, 42));
  lock table public.assignments, public.family_unavailability, public.families, public.matches, public.replacement_searches in share row exclusive mode;
  select family_id into v_family from public.profiles where team_id=p_team_id and id=auth.uid() and approved;
  if v_family is null then raise exception 'Familjekoppling krävs'; end if;
  if not exists(select 1 from public.matches where team_id=p_team_id and id=p_match_id
    and status='scheduled' and starts_at>now() and not missing_from_source)
    then raise exception 'Matchen kan inte bemannas'; end if;
  if exists(select 1 from public.family_unavailability where team_id=p_team_id and match_id=p_match_id and family_id=v_family)
    then raise exception 'Familjen är otillgänglig'; end if;
  insert into public.assignments(team_id,match_id,role,family_id,locked)
    values(p_team_id,p_match_id,p_role,v_family,true);
end; $$;
revoke all on function public.claim_open_shift(uuid,text,text) from public,anon,service_role;
grant execute on function public.claim_open_shift(uuid,text,text) to authenticated;
commit;
