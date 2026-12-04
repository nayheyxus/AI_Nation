# Network Nation

Offline LAN measurement for the machines in your nation: latency, throughput and a
local dashboard. Python standard library only — nothing to install.

```bash
python apps/network-nation/network_nation.py --help
```

## What it measures

Point it at the machines you own, on your own network, and it records what it
actually observed: round-trip latency, transfer throughput and reachability over
time. The dashboard is a local page served from the same process.

## Configuration

There is no compiled-in peer list. Peers are the ones you enter, stored in
`NETWORK_NATION_DATA` (or the path you pass on the command line).
`network-peers.example.json` and `example-paths.json` show the shapes and contain
no addresses.

## Limits

It measures; it does not fix. A peer that does not answer is reported as
unreachable. Nothing leaves your network.
