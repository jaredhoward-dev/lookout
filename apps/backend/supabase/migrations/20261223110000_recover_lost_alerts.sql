-- Two ways an alert could be lost without a trace.
--
--   1. A delivery job whose worker died stayed `running` for good: claim_job()
--      only looked at `queued` rows, so nothing ever picked it up again.
--   2. A stamped rule could miss its next occurrence. Muted while stamped, it was
--      never re-armed; edited to a condition that was already true, it kept the
--      old condition's stamp.
--
-- Function signatures are unchanged, so the existing grants still apply.

-- ---------------------------------------------------------------------------
-- 1. Reclaim abandoned jobs
-- ---------------------------------------------------------------------------
--
-- Fifteen minutes is longer than an edge function is allowed to run, so a lock
-- that old has no worker behind it. The attempt still counts, so a job that kills
-- its worker every time stops at max_attempts, left visibly `running`.

create or replace function claim_job(
  p_worker_id text,
  p_kind      text default null
)
returns table (
  id       bigint,
  kind     text,
  payload  jsonb,
  attempts smallint
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  return query
  update jobs j
  set status = 'running',
      attempts = j.attempts + 1,
      locked_at = now(),
      locked_by = p_worker_id
  where j.id = (
    select c.id
    from jobs c
    where (
        (c.status = 'queued' and c.run_after <= now())
        or (c.status = 'running' and c.locked_at < now() - interval '15 minutes')
      )
      and (p_kind is null or c.kind = p_kind)
      and c.attempts < c.max_attempts
    order by c.run_after, c.id
    limit 1
    for update skip locked
  )
  returning j.id, j.kind, j.payload, j.attempts;
end;
$$;

comment on function claim_job(text, text) is
  'Atomically claims one ready job for a worker, or one left running for over 15 minutes. FOR UPDATE SKIP LOCKED; returns zero rows when the queue is dry.';

-- ---------------------------------------------------------------------------
-- 2a. Re-arm disabled rules as well
-- ---------------------------------------------------------------------------

drop index alert_rules_stamped_idx;
create index alert_rules_stamped_idx
  on alert_rules (id)
  where last_fired_at is not null;

create or replace function evaluate_alert_rules()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_fired integer;
begin
  -- Pass 1 — re-arm. A stamped rule whose condition has gone false is ready for
  -- its next occurrence. Runs first only for readability; within one transaction
  -- both passes see the same snapshot and the same rule cannot satisfy both.
  --
  -- Disabled rules are re-armed too. Re-arming never fires anything, and leaving
  -- them stamped would carry an old occurrence past the mute.
  --
  -- WHERE matches alert_rules_stamped_idx exactly.
  update alert_rules r
  set last_fired_at = null
  from (
    select e.id
    from alert_rule_evaluations e
    where e.last_fired_at is not null
      and not e.condition_met
  ) cleared
  where r.id = cleared.id
    and r.last_fired_at is not null;

  -- Pass 2 — fire. The stamp is written by the same statement that selects the
  -- rows, and the UPDATE re-asserts `last_fired_at is null` on the target, so a
  -- concurrent tick that already stamped the row fails the re-check and this one
  -- writes no event: one event per occurrence even if the schedule overlaps.
  --
  -- A fired thesis_review also walks its review date forward, which is what
  -- takes its condition false again so pass 1 can re-arm it. Price rules re-arm
  -- when the price moves back across the threshold.
  --
  -- `candidates`' WHERE matches alert_rules_armed_idx exactly.
  with candidates as (
    select e.id, e.user_id, e.context
    from alert_rule_evaluations e
    where e.enabled
      and e.last_fired_at is null
      and e.condition_met
  ),
  stamped as (
    update alert_rules r
    set last_fired_at = now(),
        next_review_on = case
          when r.kind = 'thesis_review'
            then current_date + coalesce(r.window_days, 90)
          else r.next_review_on
        end
    from candidates c
    where r.id = c.id
      and r.enabled
      and r.last_fired_at is null
    returning r.id, c.user_id, c.context
  )
  insert into alert_events (user_id, alert_rule_id, context)
  select s.user_id, s.id, s.context
  from stamped s;

  get diagnostics v_fired = row_count;
  return v_fired;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2b. A changed condition is a new condition
-- ---------------------------------------------------------------------------
--
-- The stamp belongs to the condition that fired. Only a change to a column that
-- kind actually reads counts, so editing the note or `enabled` never repeats an
-- alert. The scan's own update is not affected: it only stamps rules whose
-- last_fired_at was null.

create function rearm_edited_alert_rule()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.last_fired_at := null;
  return new;
end;
$$;

comment on function rearm_edited_alert_rule() is
  'BEFORE UPDATE trigger on alert_rules: clears the occurrence stamp when the condition itself was edited.';

create trigger alert_rules_rearm_on_edit
  before update on alert_rules
  for each row
  when (
    old.last_fired_at is not null
    and (
      old.kind is distinct from new.kind
      or old.instrument_id is distinct from new.instrument_id
      or old.threshold is distinct from new.threshold
      or (new.kind = 'pct_move' and old.window_days is distinct from new.window_days)
      or (new.kind = 'thesis_review' and old.next_review_on is distinct from new.next_review_on)
    )
  )
  execute function rearm_edited_alert_rule();
