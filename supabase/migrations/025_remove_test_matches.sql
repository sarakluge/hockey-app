begin;
-- Remove only the two explicitly generated test fixtures, including test activity.
create temporary table removed_test_matches on commit drop as
select team_id, id from public.matches
where (id='21495:999999901' and source_id='999999901' and away_team='Testmatch 1 – obemannad')
   or (id='21495:999999902' and source_id='999999902' and away_team='Testmatch 2 – obemannad');

delete from public.shot_events x using removed_test_matches t where x.team_id=t.team_id and x.match_id=t.id;
delete from public.shot_result_history x using removed_test_matches t where x.team_id=t.team_id and x.match_id=t.id;
delete from public.shot_results x using removed_test_matches t where x.team_id=t.team_id and x.match_id=t.id;
delete from public.shot_goalie_stints x using removed_test_matches t where x.team_id=t.team_id and x.match_id=t.id;
delete from public.shot_counters x using removed_test_matches t where x.team_id=t.team_id and x.match_id=t.id;
delete from public.shot_devices x using removed_test_matches t where x.team_id=t.team_id and x.match_id=t.id;
delete from public.shot_sessions x using removed_test_matches t where x.team_id=t.team_id and x.match_id=t.id;
delete from public.replacement_searches x using removed_test_matches t where x.team_id=t.team_id and x.match_id=t.id;
delete from public.match_changes x using removed_test_matches t where x.team_id=t.team_id and x.match_id=t.id;
delete from public.assignments x using removed_test_matches t where x.team_id=t.team_id and x.match_id=t.id;
delete from public.matches x using removed_test_matches t where x.team_id=t.team_id and x.id=t.id;
commit;
