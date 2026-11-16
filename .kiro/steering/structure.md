---
inclusion: always
---

# Repo structure

```
revenant/
├── .kiro/
│   ├── steering/          rules Kiro follows
│   ├── specs/             one folder per spec
│   ├── hooks/             one JSON file per hook
│   ├── agents/            sync-auditor.json
│   └── settings/mcp.json  MCP servers for this workspace
├── packages/
│   ├── kit/               @revenant/kit, the skeleton
│   ├── sync-server/       @y/websocket-server + /health
│   └── mcp/               revenant-mcp
├── apps/
│   ├── lantern/           app 1
│   └── exquisite-corpse/  app 2
├── power/                 Revenant Power: plugin.json, mcp.json, skills/
├── docs/                  architecture.md, kiro-journal.md, device-tests.md, screenshots/
├── LICENSE                MIT
└── README.md
```

Night Watch lives in a separate repo, `night-watch`. Never put it in this one.

## Rules

- Apps import only from `@revenant/kit`. They never import Yjs, y-indexeddb or y-websocket directly.
- Each app stays in its own folder under `apps/`. Never merge them or move one elsewhere (hackathon rule).
- Merge policy implementations live in `packages/kit/src/policies.ts`.
- Séance code lives in a `seance/` folder inside the package or app that uses it.
- Document schemas live in files named `*.doc.ts` and are defined with `defineDoc`.
- Tests sit beside the code as `*.test.ts`. Property tests are named `*.props.test.ts`.
- Package names use the `@revenant/` scope, except `revenant-mcp`, which is published under that name.
- Files and folders use kebab-case. React components use PascalCase.
- `.kiro/` stays committed and must never be listed in `.gitignore`.
- `private/` holds local planning notes. Never reference or commit it.
