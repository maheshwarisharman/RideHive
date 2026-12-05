-- RideHive pgTAP Database and RLS Tests
BEGIN;
SELECT plan(24);

-- Test 1: PostGIS and btree_gist extensions are installed
SELECT has_extension('postgis', 'PostGIS extension should be installed');
SELECT has_extension('btree_gist', 'btree_gist extension should be installed');

-- Test 2: Core and AI tables exist
SELECT has_table('public', 'profiles', 'profiles table should exist');
SELECT has_table('public', 'profile_private', 'profile_private table should exist');
SELECT has_table('public', 'pools', 'pools table should exist');
SELECT has_table('public', 'pool_members', 'pool_members table should exist');
SELECT has_table('public', 'settlements', 'settlements table should exist');
SELECT has_table('public', 'ride_requests', 'ride_requests table should exist');
SELECT has_table('public', 'academic_calendar_events', 'academic_calendar_events table should exist');
SELECT has_table('public', 'fare_config', 'fare_config table should exist');
SELECT has_table('public', 'nudges', 'nudges table should exist');
SELECT has_table('public', 'matching_runs', 'matching_runs table should exist');
SELECT has_table('public', 'forecast_runs', 'forecast_runs table should exist');
SELECT has_table('ml', 'demand_observations', 'ml.demand_observations table should exist');
SELECT has_table('ml', 'model_versions', 'ml.model_versions table should exist');
SELECT has_table('ml', 'demand_forecasts', 'ml.demand_forecasts table should exist');

-- Test 3: RLS is enabled on sensitive & AI tables
SELECT row_level_security_active('public', 'profiles', 'RLS should be active on profiles');
SELECT row_level_security_active('public', 'profile_private', 'RLS should be active on profile_private');
SELECT row_level_security_active('public', 'pool_messages', 'RLS should be active on pool_messages');
SELECT row_level_security_active('public', 'settlements', 'RLS should be active on settlements');
SELECT row_level_security_active('public', 'ride_requests', 'RLS should be active on ride_requests');
SELECT row_level_security_active('public', 'nudges', 'RLS should be active on nudges');

-- Test 4: Key RPCs exist
SELECT has_function('public', 'rpc_join_pool', ARRAY['uuid', 'uuid'], 'rpc_join_pool should exist');
SELECT has_function('public', 'rpc_accept_nudge', ARRAY['uuid'], 'rpc_accept_nudge should exist');

SELECT * FROM finish();
ROLLBACK;
