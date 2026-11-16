---
inclusion: always
---

# Local-first non-negotiables

These rules apply to every package and app. Breaking one is a data-loss bug, even if the tests pass.

1. **Render from local first.** Every screen renders from the local document in IndexedDB before any network activity. The network only shares changes later.
2. **Every field declares a merge policy.** Use one of `lww`, `counter`, `max`, `set`, `text`, `log`, `claim`. No field gets last-write-wins by accident. Use `lww` only on purpose, for low-risk fields such as titles and labels.
3. **Never read-modify-write a shared number.** Quantities, headcounts and votes use `counter` and change by increments. Never read a value, change it, and write it back.
4. **IDs are made on the device.** Generate IDs locally (for example `crypto.randomUUID()`). Never wait on a server to assign one.
5. **Never block the UI on the network.** No spinner, disabled button or `await` on a network call stands between a user and an edit. Sync status shows in the Spirit Meter, not as a blocker.

## Related rules

- `claim` gives one deterministic winner plus a visible conflict record naming every claimant. Never resolve a claim silently.
- `max` must never let a calmer or older value overwrite a higher one, such as urgency or a part's `done` flag.
- Merges must be order-independent and idempotent. Replicas that receive the same changes in any order, with duplicates, end identical.
- If a requirement is unclear about how concurrent edits should merge, ask before choosing a policy.
