# Reusing the Pixel Agents office in RAX

[Pixel Agents](https://github.com/pixel-agents-hq/pixel-agents) provides the
original [Canvas renderer and office engine](https://github.com/pixel-agents-hq/pixel-agents/blob/746663cbc0a35ac7a9ed27b2e5f26f1ad5fe38bc/CONTRIBUTING.md#project-structure).
The Console bundles the map, wardrobe, furniture, pathfinding and animation
from reviewed upstream commit `746663cbc0a35ac7a9ed27b2e5f26f1ad5fe38bc`.

The Canvas sits in the authenticated workroom beside the RAX Leader chat.
A read-only adapter consumes the same workspace state used by the accessible
status list. A solo conversation shows only the Leader; the predefined team
exercise adds its drafting and review roles. Those roles are not claims that
separate customer-managed Agent runtimes have been provisioned. The roster
shows no workers for absent roles, and approval uses the upstream waiting
indicator. Usage is RAX data and stays on the separate Usage page.

RAX does not run the upstream standalone server, include its terminal or
file editor, register hooks, read host transcripts, or expose the private
Tailnet office. The renderer has no external runtime imports and the art
ships with the signed Gateway build. The page pauses animation outside the
viewport, in background tabs, and when reduced motion is selected.

Upstream software is [MIT licensed](https://github.com/pixel-agents-hq/pixel-agents/blob/746663cbc0a35ac7a9ed27b2e5f26f1ad5fe38bc/LICENSE).
The owner confirmed reuse of the upstream material. The bundle ships only
the default upstream office and wardrobe, not an existing private layout,
an external asset pack, or additional fonts. The in-Console attribution links
to the full MIT text.

The public AI Office page reuses the same default layout, art and renderer
through static `/site/` assets. Its three sample stages are scripted in the
browser. Opening the demo does not call a model, create a task, or read any
account or tenant data. It plays once while visible, with replay and pause
controls; stages can also be selected without motion.

## Rebuild without executing the upstream project

Download the source archive for the pinned commit, then run:

```sh
pnpm vendor:pixel-agents <archive.tar.gz>
```

The importer verifies the archive checksum before reading it. It builds
only the browser renderer and reads the original assets into the compact
pack checked into the Gateway. It stores the source and output checksums in
the accompanying manifest. Production builds do not fetch upstream code.
Review the archive, artwork rights and build entry points before updating
the pin.
