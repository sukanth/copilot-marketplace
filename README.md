# copilot-marketplace

Private plugin marketplace for [@sukanth](https://github.com/sukanth)'s GitHub Copilot setup.
Everything personal that used to be copied into `~/.copilot/skills`, `~/.copilot/agents` and
`~/.copilot/extensions` now ships from here as a plugin, so every machine installs the same
versions and the app keeps them updated.

## Plugins

### `sukanth-personal`

| Kind | Name | Notes |
|---|---|---|
| Skill | `autonomous-delivery` | Orchestrator-worker delivery (v2.1.0, MIT, Evan Boyle) |
| Skill | `demo-video` | Narrated demo videos from real evidence |
| Skill | `pr-review` | Multi-model consensus PR review for Azure DevOps and GitHub |
| Skill | `grilling`, `grill-me` | Stress-test a plan (MIT, mattpocock/skills); `grill-me` is an alias |
| Agent | `Bicep Planning` | `agents/bicep-plan.agent.md` (MIT, github/awesome-copilot) |
| Canvas extension | `capability-atlas` | Search and manage skills, MCP servers, plugins, agents and canvases |
| Canvas extension | `gmail-triage` | Gmail Triage Desk |
| Canvas extension | `personal-todo` | Personal To-Dos |
| Canvas extension | `session-manager` | Session dashboard seeded by the agent |

Canvas extensions keep their data (OAuth client, mail state, to-dos, snapshots) outside the plugin,
in `~/.copilot/extensions/<name>/artifacts/`, so it survives plugin updates and is never published.

## Install

Machines managed by [sukanth/copilot-config](https://github.com/sukanth/copilot-config) register
this marketplace and enable the plugin automatically on their next sync. By hand:

```sh
copilot plugin marketplace add sukanth/copilot-marketplace
copilot plugin install sukanth-personal@sukanth
```

Then start a new session (or restart the app). The repository is private, so the machine needs a
GitHub sign-in that can read it (`gh auth login` as @sukanth).

## Updating a component

Edit it here, bump `version` in both `plugins/sukanth-personal/.claude-plugin/plugin.json` and
`.claude-plugin/marketplace.json`, and push. Machines pick it up with
`copilot plugin marketplace update sukanth && copilot plugin update sukanth-personal@sukanth`
(the copilot-config sync runs this for you).

## Never commit

Secrets, tokens, OAuth clients, or any extension `artifacts/` folder. `.gitignore` blocks the
known locations.
