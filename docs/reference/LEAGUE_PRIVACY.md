# Ghost League — what it sends and keeps (#660 C)

The Ghost League is online and opt-in. A build made without a league URL has none of its code
(`src/config/league.ts`). In a build that has one, it is **off** until the player joins in
Options → General → Ghost League, and the game plays the same without it, offline included.

## What is sent, and when

| When | What |
|------|------|
| Before joining | Nothing, until the player opens the boards. Opening them reads public pages with no key. |
| Joining, or changing the name | The name the player typed (2–20 characters) and the device key. |
| Finishing a run started with **Race for the board**, or a race with a friend with the lobby's league box ticked (it starts unticked) | The run's record, when it started and ended by the device's clock, and the river's level if it is a player river. |
| Reading a board after joining | The device key, so the board can mark the player's own place. |
| Leaving | The device key, with the request to erase everything under it. |

A run started any other way (START, a daily run, a Workshop test, a race with the box unticked) is never
sent. A race with a friend goes between the two browsers and not through the league: [`RACE.md`](./RACE.md).

**The device key** is 32 random bytes made at joining. It is not derived from the device or from
anything the player did. It is the whole identity: there is no account, email or password. The
service stores its SHA-256, never the key. Someone who clears the site's data loses the key, and with
it the ability to erase their entries themselves (see *Erasure*).

**The run's record** (`.wsrun`, [`RUN_RECORD.md`](./RUN_RECORD.md)) holds every step's input and
where the camera pointed, the map, vehicle, hour, assists and graphics preset, the build, and the
run's result. That is the timing of one player's hands for one run, which is why it goes only to the
service and is never served to anyone.

**A player river's level** is sent in full with the first run on it, name included, and is
published: anyone can open it from the boards and race it. Racing one's own river for the board
shares it.

## What other people can see

On a board, without joining: the name, the time, the rank, the day the time was accepted, and the
run's ghost (the vehicle's path, as in a `.wsghost`). For a player river: its name and level. The
record, the device key, the graphics preset and the checks' details are not public.

## What is kept, and for how long

| What | Kept |
|------|------|
| Name, SHA-256 of the key, date joined | Until the player leaves |
| Submissions: when played, length, build, preset, verdict | 30 days |
| A run's record, unranked or beaten by the same player | Dropped with its submission or when the better run takes its place |
| A ranked run's record | Until its board has been closed for about a month (it is what a new build re-checks, [`LEAGUE_SERVICE.md`](./LEAGUE_SERVICE.md)) |
| A ranked entry: time, splits, ghost | Until the player leaves |
| A player river's level | While any run or board uses it |

The service counts requests per network address in memory to limit abuse. It does not store or log
the address, nor the key. The host it runs on, and a proxy in front of it, see addresses as any web
host does; their own logs are outside this list, and whoever runs the service has to say what those
keep.

There are no cookies, analytics or third parties in the league's code. The service itself uses a
Postgres database and file storage, which the operator picks.

## Erasure

**Leave the league** deletes the device, every entry on every board (closed seasons too), its
records and ghosts, and any river that only it had raced. On the device it takes effect at once:
the queue is dropped and nothing more is sent. If the service cannot be reached, the game asks again
on each visit until it has confirmed, and Options says so. A ghost that someone else already
downloaded is a file on their device, and nobody can recall it.

A player who lost the key can ask the operator, naming the board and the entry
(`admin remove`, [`LEAGUE_SERVICE.md`](./LEAGUE_SERVICE.md), *Moderation*). The operator cannot tell that the asker is that player,
only that the entry exists.

## On the device

The key, the name and up to five recent league runs are in the game's saved data (IndexedDB, or
`localStorage` where that is unavailable). A record is dropped from there once the service has it.
A run waiting for the network may also wait in the service worker's background-sync queue, in
browsers that have one.
