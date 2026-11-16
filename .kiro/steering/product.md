---
inclusion: always
---

# Product: Revenant

Revenant is a Kiro-native starter kit for offline-first apps whose data refuses to die. Apps built on it work with no network, never lose an edit, and ship a Kiro setup that writes sync code correctly. It is a Kiroween 2026 entry in the Skeleton Crew category.

## Problem

Apps fail where networks are worst: relief camps, rural clinics, field surveys, long commutes. AI coding agents tend to write naive last-write-wins sync that silently deletes someone's edit. Revenant makes every merge rule explicit and proves it with property-based tests.

## Users

- Developers building for low-connectivity users. They use the kit, the Revenant Power and revenant-mcp.
- Field teams who use those apps. Lantern is built for them.

## What ships

- **Kit** (`@revenant/kit`): CRDT documents (Yjs) with a merge policy on every field, IndexedDB storage, WebSocket sync, séance (QR) sync, and the Spirit Meter sync-status UI.
- **Sync server**: stock `@y/websocket-server` with persistence and `/health`.
- **Lantern** (app 1): offline needs-and-supplies board for relief-camp volunteers and a coordinator. Needs board by urgency, quantity edits, "I'll deliver this" claims with conflict cards, delivery log, CSV export, installable PWA.
- **Exquisite Corpse** (app 2): multiplayer surrealist drawing game. Each player draws one body part (head, torso, legs), sees only the neck-line strip above it, and the creature is stitched together at the reveal. Works offline.
- **revenant-mcp**: MCP server with `inspect_room`, `simulate_partition`, `run_convergence_check`, `explain_policy`.
- **Revenant Power**: Kiro Power with skills `make-it-offline`, `choose-merge-policy`, `add-seance`.
- **Night Watch**: Kiro Crew app in a separate repo (`night-watch`) that runs chaos tests nightly and files GitHub issues.

## The demo moment

Two phones in airplane mode edit the same board, then sync by flashing animated QR codes at each other's cameras. Nothing is lost.

## Product constraints

- No accounts or logins. Judges need no credentials.
- Both apps and the sync server stay live and free until Jan 29, 2027.
- Demo data: a `camp-7` board with about 15 items across all urgency levels, plus a gallery of three or four creatures.
- Spooky metaphors (candles, ghosts, séances) must carry meaning. Nothing decorative slows a user down.
