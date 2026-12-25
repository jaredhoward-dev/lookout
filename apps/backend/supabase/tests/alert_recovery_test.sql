-- Alerts that used to be lost: jobs abandoned by a dead worker, and rules that
-- carried an old occurrence's stamp into a new one.
--
-- Assertions are per rule and per job rather than on evaluate_alert_rules()'s
-- return value, so seeded rules cannot change the answer.
begin;
select plan(12);

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password,
  email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data, is_super_admin,
  confirmation_token, recovery_token, email_change_token_new, email_change
) values
  ('00000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-00000000b001',
   'authenticated', 'authenticated', 'recovery@test.invalid', 'x',
   now(), now(), now(), '{"provider":"email"}', '{}', false, '', '', '', '');

insert into instruments (id, symbol, name) values
  ('00000000-0000-0000-0000-00000000b101', 'TRCVR', 'Recovery fixture');

-- ---------------------------------------------------------------------------
-- Abandoned jobs
-- ---------------------------------------------------------------------------

-- Any job already in this database is out of the way, so claims are predictable.
update jobs set status = 'done' where status in ('queued', 'running');

insert into jobs (kind, payload, status, attempts, locked_by, locked_at) values
  ('alert_push', '{"alert_event_id":"abandoned"}', 'running', 1, 'dead',  now() - interval '16 minutes'),
  ('alert_push', '{"alert_event_id":"working"}',   'running', 1, 'alive', now() - interval '14 minutes'),
  ('alert_push', '{"alert_event_id":"exhausted"}', 'running', 5, 'dead',  now() - interval '16 minutes');

select is(
  (select array[payload ->> 'alert_event_id', attempts::text] from claim_job('rescuer', 'alert_push')),
  array['abandoned', '2'],
  'a job whose worker died is claimed again, and the lost attempt still counts');

select is(
  (select locked_by from jobs where payload ->> 'alert_event_id' = 'abandoned'),
  'rescuer', 'the lock moves to the new worker');

select is(
  (select count(*) from claim_job('rescuer', 'alert_push')),
  0::bigint, 'a job still inside its lock, or out of attempts, is not handed out');

-- ---------------------------------------------------------------------------
-- Muting across an occurrence
-- ---------------------------------------------------------------------------

insert into quotes (instrument_id, as_of, price, source) values
  ('00000000-0000-0000-0000-00000000b101', now() - interval '50 minutes', 100, 'stub');

insert into alert_rules (id, user_id, instrument_id, kind, threshold, note) values
  ('00000000-0000-0000-0000-00000000b201', '00000000-0000-0000-0000-00000000b001',
   '00000000-0000-0000-0000-00000000b101', 'price_below', 150, 'muted later'),
  ('00000000-0000-0000-0000-00000000b202', '00000000-0000-0000-0000-00000000b001',
   '00000000-0000-0000-0000-00000000b101', 'price_below', 150, 'edited later');

select evaluate_alert_rules();

update alert_rules set enabled = false where id = '00000000-0000-0000-0000-00000000b201';
select evaluate_alert_rules();
select isnt(
  (select last_fired_at from alert_rules where id = '00000000-0000-0000-0000-00000000b201'),
  null, 'muting alone does not re-arm: the occurrence is still in progress');

insert into quotes (instrument_id, as_of, price, source) values
  ('00000000-0000-0000-0000-00000000b101', now() - interval '40 minutes', 200, 'stub');
select evaluate_alert_rules();
select is(
  (select last_fired_at from alert_rules where id = '00000000-0000-0000-0000-00000000b201'),
  null, 'a muted rule is re-armed when its condition goes false');

insert into quotes (instrument_id, as_of, price, source) values
  ('00000000-0000-0000-0000-00000000b101', now() - interval '30 minutes', 100, 'stub');
select evaluate_alert_rules();
select is(
  (select count(*) from alert_events where alert_rule_id = '00000000-0000-0000-0000-00000000b201'),
  1::bigint, 'but a muted rule still never fires');

update alert_rules set enabled = true where id = '00000000-0000-0000-0000-00000000b201';
select evaluate_alert_rules();
select is(
  (select count(*) from alert_events where alert_rule_id = '00000000-0000-0000-0000-00000000b201'),
  2::bigint, 'unmuted, it fires for the new occurrence');

-- ---------------------------------------------------------------------------
-- Editing a rule that has fired
-- ---------------------------------------------------------------------------

-- Fired twice by now: at 100, and again after the trip to 200 and back.
select is(
  (select count(*) from alert_events where alert_rule_id = '00000000-0000-0000-0000-00000000b202'),
  2::bigint, 'the rule to be edited has fired and is stamped');

update alert_rules set note = 'reworded' where id = '00000000-0000-0000-0000-00000000b202';
select isnt(
  (select last_fired_at from alert_rules where id = '00000000-0000-0000-0000-00000000b202'),
  null, 'editing the note does not repeat the alert');

-- Edited as the signed-in owner: the trigger, not the caller, writes the stamp,
-- so the column-level grant must not get in its way.
set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000b001","role":"authenticated"}',
  true);
select lives_ok(
  $$update alert_rules set threshold = 120 where id = '00000000-0000-0000-0000-00000000b202'$$,
  'the owner can edit the threshold of a rule that has fired');
reset role;

select is(
  (select last_fired_at from alert_rules where id = '00000000-0000-0000-0000-00000000b202'),
  null, 'changing the threshold re-arms the rule');

select evaluate_alert_rules();
select is(
  (select count(*) from alert_events where alert_rule_id = '00000000-0000-0000-0000-00000000b202'),
  3::bigint, 'so a new condition that is already true fires, as a new rule would');

select * from finish();
rollback;
