begin;
create function public.release_open_shift(p_team_id uuid,p_match_id text,p_role text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_family uuid;
begin
  if not public.is_approved(p_team_id) then raise exception 'Godkänt konto krävs'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_team_id::text,0));
  perform pg_advisory_xact_lock(hashtextextended(p_team_id::text,42));
  lock table public.assignments,public.family_unavailability,public.families,public.matches,public.replacement_searches in share row exclusive mode;
  select family_id into v_family from public.profiles where team_id=p_team_id and id=auth.uid() and approved;
  if v_family is null then raise exception 'Familjekoppling krävs'; end if;
  if not exists(select 1 from public.matches where team_id=p_team_id and id=p_match_id and status='scheduled' and starts_at>now()) then raise exception 'Matchen har börjat eller är inte spelbar'; end if;
  if (select count(distinct role) from public.assignments where team_id=p_team_id and match_id=p_match_id)>=6 then raise exception 'Alla pass är tillsatta. Använd Hitta ersättare.'; end if;
  if exists(select 1 from public.replacement_searches where team_id=p_team_id and match_id=p_match_id and role=p_role and status='searching') then raise exception 'En ersättarsökning pågår'; end if;
  delete from public.assignments where team_id=p_team_id and match_id=p_match_id and role=p_role and family_id=v_family;
  if not found then raise exception 'Endast egna pass kan ångras'; end if;
end; $$;
revoke all on function public.release_open_shift(uuid,text,text) from public,anon,service_role;
grant execute on function public.release_open_shift(uuid,text,text) to authenticated;
commit;
