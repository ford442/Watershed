-- Ghost League (#660 B): seasons, boards, entries, devices, and the queue of submissions.
--
-- Its own schema, not `public`: a Supabase project exposes `public` through its REST API, and
-- nothing here is for a browser to read. Row level security is on with no policies as well, so a
-- role that is not the service's owner sees nothing even if the schema is exposed one day.

create table league.seasons (
  id integer generated always as identity primary key,
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  -- Why it opened: 'first' or the difference that closed the one before.
  reason text not null
);
-- One season is open at a time.
create unique index seasons_one_open on league.seasons ((true)) where closed_at is null;

-- The verifier builds the service has admitted, each to the season whose boards it may write to.
create table league.builds (
  key text primary key,
  season_id integer not null references league.seasons (id),
  abi integer not null,
  wasm text not null,
  sim text not null,
  commit text not null,
  admitted_at timestamptz not null default now()
);

create table league.devices (
  id uuid primary key default gen_random_uuid(),
  -- SHA-256 of the key the device holds. The key itself is never stored.
  key_hash bytea not null unique check (octet_length(key_hash) = 32),
  name text not null check (char_length(name) between 2 and 20),
  created_at timestamptz not null default now(),
  blocked_at timestamptz
);

-- Workshop rivers, by content hash. The first level sent under a hash is the river: a run on
-- another level that was made to share it is re-simulated on this one, and does not verify.
create table league.rivers (
  hash text primary key check (hash ~ '^[0-9a-f]{8}$'),
  name text not null,
  level_blob text not null,
  -- The server's novice finished it (null until it has tried).
  verified boolean,
  verified_build text,
  created_at timestamptz not null default now(),
  blocked_at timestamptz
);

create table league.boards (
  id bigint generated always as identity primary key,
  season_id integer not null references league.seasons (id),
  key text not null,
  kind text not null check (kind in ('daily', 'river')),
  river_hash text references league.rivers (hash),
  -- The date or ISO week it is for.
  period text not null,
  opened_at timestamptz not null default now(),
  frozen_at timestamptz,
  unique (season_id, key)
);
create index boards_week_rivers on league.boards (season_id, period) where kind = 'river';

create table league.submissions (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references league.devices (id) on delete cascade,
  -- SHA-256 over the setup and the step log: the same run sent twice is one submission.
  digest bytea not null unique check (octet_length(digest) = 32),
  received_at timestamptz not null default now(),
  -- When it was played, on the service's clock.
  started_at timestamptz not null,
  finished_at timestamptz not null,
  steps integer not null,
  -- The build the record says it was made on, and the quality preset it was played at.
  abi integer not null,
  wasm text not null,
  sim text not null,
  quality text not null,
  state text not null default 'queued' check (state in ('queued', 'running', 'ranked', 'unranked', 'rejected', 'failed')),
  reason text,
  -- The re-simulation's differences or refusals, for the operator. Never sent to a client.
  detail text,
  record_blob text,
  river_hash text references league.rivers (hash),
  attempts smallint not null default 0,
  leased_until timestamptz,
  verified jsonb,
  cpu_ms integer not null default 0,
  build_key text,
  entry_id uuid,
  time_ms integer,
  best boolean
);
create index submissions_queue on league.submissions (received_at) where state in ('queued', 'running');
create index submissions_device on league.submissions (device_id, received_at desc);

create table league.entries (
  id uuid primary key default gen_random_uuid(),
  board_id bigint not null references league.boards (id),
  device_id uuid not null references league.devices (id) on delete cascade,
  submission_id uuid references league.submissions (id) on delete set null,
  -- The re-simulated finish, never the claim's.
  time_ms integer not null check (time_ms > 0),
  splits jsonb not null,
  digest bytea not null,
  -- The evidence, dropped a month after the board closed (server/src/maintenance.ts).
  record_blob text,
  ghost_blob text,
  build_key text not null references league.builds (key),
  quality text not null,
  created_at timestamptz not null default now(),
  -- A device holds one place on a board: its best.
  unique (board_id, device_id)
);
create index entries_digest on league.entries (digest);
create index entries_rank on league.entries (board_id, time_ms, created_at, id);

alter table league.submissions
  add constraint submissions_entry foreign key (entry_id) references league.entries (id) on delete set null;

-- A frozen board does not change: no new entry, no better time. An entry may still leave it (a
-- player erases their data; the operator blocks a device), which moves nobody's time.
create function league.refuse_frozen_board() returns trigger language plpgsql as $$
begin
  if exists (select 1 from league.boards b where b.id = new.board_id and b.frozen_at is not null) then
    if tg_op = 'UPDATE' and new.time_ms = old.time_ms and new.board_id = old.board_id
       and new.device_id = old.device_id and new.created_at = old.created_at then
      return new;
    end if;
    raise exception 'board % is frozen', new.board_id using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger entries_frozen before insert or update on league.entries
  for each row execute function league.refuse_frozen_board();

alter table league.seasons enable row level security;
alter table league.builds enable row level security;
alter table league.devices enable row level security;
alter table league.rivers enable row level security;
alter table league.boards enable row level security;
alter table league.submissions enable row level security;
alter table league.entries enable row level security;
