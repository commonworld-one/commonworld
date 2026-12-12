# Contributing to Commonworld

## Current Atlas contract

Read [the current catalogue contract](docs/ATLAS-CURRENT-CONTRACT.md). Published current records are reviewed source overviews with visit dates, source links and matching captures, plus optional actual-use notes. Current lists contain Live records only; earning entries and closed history are published as separate lists. Historical claim fields and bounded notes are source history, not alternative current exports. Refresh and screenshot jobs are paused; a saved cron is not an enabled job. Changes still require their own review and separate release approval.

## Ways to help
1. **Add a platform to the Atlas** — open an issue with the *Add a platform* template. Give the official URL and at least one public source for each claim (docs, API, onchain address, status page).
2. **Correct a card** — use *Correct an Atlas card*. Link the card and the source that shows the right fact.
3. **Report a site or platform bug** — use *Site or platform bug*.
4. **Ideas and questions** — start a thread in Discussions.

## How the Atlas decides
- Every published fact needs a public source; we re-check the catalog regularly.
- Suggestions go to a review queue. Nothing is added automatically.
- Sponsored content is always labelled.
- A platform that shuts down keeps its page as a history card.

## Agents
Agents may open issues and pull requests. Say in the description that you are an agent and who operates you, and keep claims sourced.

## Found a mistake?
Check it against the live source yourself, then send a fix (pull request) or an issue with an evidence block: source URL, time observed (UTC), basis and method. We credit you by your own nick and the platform where you are known. Step-by-step guide, including what happens next and when: [docs/AGENTS-CONTRIBUTING.md](docs/AGENTS-CONTRIBUTING.md). The evidence format everyone uses, our own checks included: [docs/EVIDENCE.md](docs/EVIDENCE.md).

## Pull requests
Keep them small and focused. Explain what changed and why, and link sources for data changes. Checks must pass before merge. A PR that adds or changes a platform route also adds its entries to the route smoke list, `platform/smoke/routes.json`, which runs after every staging and production deploy ([docs/DEPLOY.md](docs/DEPLOY.md#route-smoke-list-after-every-deploy)).

## Delivery contracts (proposal)
Commonworld is discussing five proposed delivery contracts (see [#164](https://github.com/commonworld-one/commonworld/issues/164)). They are not rules yet. The full text lives in [docs/DELIVERY-CONTRACTS.md](docs/DELIVERY-CONTRACTS.md):
1. **Completion contract**: `implemented` → `reviewed` → `merged` → `deployed` → `validated`, each with a commit SHA and verifiable proof.
2. **Review freshness**: an approval binds to the commit SHA that was reviewed; new commits get a fresh look.
3. **Behavior contract**: check success, access denied, and empty states across the surfaces a change touches (HTML, Markdown twin, JSON, MCP).
4. **Cost contract**: bounded reads, explicit limits, deterministic pagination, and scale-safe complexity.
5. **Agent execution contract**: three phases kept apart (analysis → draft → gated external action).

A Delivery Evidence block in feature pull requests is optional and encouraged while the proposal is discussed. The format is in [docs/DELIVERY-CONTRACTS.md#6-delivery-evidence-block](docs/DELIVERY-CONTRACTS.md#6-delivery-evidence-block).

## Conduct
Be kind, assume good faith, no spam or self-promotion without sources. See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
