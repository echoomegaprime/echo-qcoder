# Upstream pin review, 2026-12-09

Snapshot taken 2026-12-09T02:44:25Z (2026-12-08 20:44 America/Chicago). Trigger: the scheduled QCoder Autonomy Tick has failed its `upstream-drift` gate on `main` since the pins of 2026-08-09 aged (issue #60, for example run 48134001022).

## What a pin is here

`scripts/validate-powerpack.mjs --online` compares each entry's `commit` with `git ls-remote <source>.git HEAD` and compares `licenseSha256` with the SHA-256 of the license file fetched from the entry's `branch`. The `commit` field is provenance only: no installer or launcher reads it. What actually installs is the exact `package` version, and this review changes no `package` value.

## Method, applied to every moved pin

1. New head read twice from independent paths: `git ls-remote <source>.git HEAD` and the GitHub REST API `GET /repos/{repo}/commits/{branch}`. Both had to agree.
2. Ancestry: `GET /repos/{repo}/compare/{old}...{new}` had to report `status: ahead`, `behind_by: 0`, so the new commit is a descendant of the old pin and upstream history was not rewritten.
3. License: the license file was fetched from `raw.githubusercontent.com` at the old commit, at the new commit and at the branch, and hashed the way the validator hashes it (SHA-256 of the decoded text). The old-commit digest had to equal the recorded digest. The git blob id of the license file and the set of top-level license files were also compared between the old and new trees.
4. The branch recorded in the manifest had to still be the upstream default branch, and the repository had to be unarchived with GitHub detecting the declared license.

This is an identity, ancestry and license review. It is not a line-by-line code review of the upstream ranges, several of which exceed a thousand commits; the GitHub compare API lists at most 300 changed files per range. That is why no package version is raised here.

## Re-pinned (17)

| Pin                   | Posture     | Old commit                                 | New commit                                 | Upstream range                                   | License digest           | Head commit signed | Package (unchanged)           |
| --------------------- | ----------- | ------------------------------------------ | ------------------------------------------ | ------------------------------------------------ | ------------------------ | ------------------ | ----------------------------- |
| `qwen-code`           | integrated  | `55e20db328248436ae65743986906ff1fbc5ea58` | `ce7ceabb4b5f1d2f03fbce77e222a2f8b6eb144f` | 5267 commits, 2026-08-09 to 2026-12-09; behind 0 | unchanged `55367b61ccd2` | yes                | `@qwen-code/qwen-code@0.21.8` |
| `ast-grep`            | integrated  | `e8c70a7c7a6f8b73827e507b65201da8cea0ab79` | `4b77519beee4e10c4d1cce160c905f70604e0c45` | 222 commits, 2026-08-07 to 2026-12-08; behind 0  | unchanged `81471889c77b` | yes                | `@ast-grep/cli@0.45.1`        |
| `goose`               | reference   | `064244e6bddf641876676f054a006b7da1da5182` | `c8a5a0be5097fac530412965dd7a004f34cf2b71` | 908 commits, 2026-08-08 to 2026-12-08; behind 0  | unchanged `44459b86c2e9` | yes                | none                          |
| `openhands-agent-sdk` | reference   | `684ea6a07041b8d049813e375675821a57fdf5ed` | `1d2e6374d6ec686b557cd63d5991826f07db1162` | 1096 commits, 2026-08-09 to 2026-12-09; behind 0 | unchanged `14a9b631c658` | yes                | none                          |
| `mini-swe-agent`      | installable | `a83fcae82d2a08f0ee0c688f9d137b3566c097f8` | `04d809ceab9df28f9adaed044884180159172930` | 3 commits, 2026-07-23 to 2026-09-03; behind 0    | unchanged `0f796e58f91d` | no                 | `mini-swe-agent==2.4.6`       |
| `browser-use`         | reference   | `32601887cfbc9f4f1e3cad3e2b678e56aeaeaae4` | `6cc0b70b6d20d43d41d20fd9c30e4e4888c78feb` | 1130 commits, 2026-08-06 to 2026-12-08; behind 0 | unchanged `135c57671b0e` | yes                | `browser-use==0.13.7`         |
| `playwright-mcp`      | sidecar     | `7e0457a7cbf88823bf0146d12c46ae12c6818247` | `24f972d84083d56f87e95e41cf7dfa617b76f8a0` | 69 commits, 2026-08-07 to 2026-12-07; behind 0   | unchanged `9a7110fc2d2f` | yes                | `@playwright/mcp@0.0.78`      |
| `spec-kit`            | reference   | `684b3d8e05263a7c1948d3d0699ab1cb4f77c3d5` | `80556f5d4e9c12ae1d0ea99118ce8d28495245b3` | 868 commits, 2026-08-07 to 2026-12-08; behind 0  | unchanged `2510b446bc1f` | yes                | none                          |
| `markitdown`          | sidecar     | `fd239d5d2be43d9b68329730206b9312c7d5a388` | `06dd724d5ea980f03a25de87a02f5d25c68addd3` | 120 commits, 2026-07-29 to 2026-12-03; behind 0  | unchanged `c2cfccb812fe` | yes                | none                          |
| `pr-agent`            | reference   | `064a305c8aac1543edf63b5a6baadcdd942831ac` | `c5af43a14fc9830574e37edce3b7a85a31d68555` | 1667 commits, 2026-08-09 to 2026-12-05; behind 0 | unchanged `ea19f3b6bfd7` | yes                | none                          |
| `superpowers`         | reference   | `44c9b2d6e889982ac18c27d05a19fefe335194e1` | `22f0b463e7a5e579904dd6211a520321035526f7` | 7 commits, 2026-07-28 to 2026-11-03; behind 0    | unchanged `a37e0e969714` | yes                | none                          |
| `nuclei`              | sidecar     | `dfdfa5fd65503a3884f2098a1c9d4d5f28bf1756` | `70251677d32636139bcf2bd617aece113257f7bf` | 1133 commits, 2026-08-09 to 2026-12-08; behind 0 | unchanged `5fa6644d2dd1` | yes                | none                          |
| `garak`               | sidecar     | `cafbe992780df70015de7295ca026b70c4629ada` | `ec9cdb0b9a69f79df4fadfab9ad4baac8f3257d5` | 488 commits, 2026-08-07 to 2026-12-07; behind 0  | unchanged `f12c175308d6` | yes                | `garak==0.16.0`               |
| `promptfoo`           | reference   | `49c0f6d77496c022c6d32e362522993bb0d72d42` | `1ea21afd3887f8ccff4a164e8553dbe51f0dcff9` | 1661 commits, 2026-08-07 to 2026-12-08; behind 0 | unchanged `bf813686553f` | yes                | `promptfoo@0.122.0`           |
| `faster-whisper`      | sidecar     | `ed9a06cd89a93e47838f564998a6c09b655d7f43` | `6cb639e70786aea42b9233006ae60eaf07190bdb` | 16 commits, 2025-11-19 to 2026-11-12; behind 0   | unchanged `af6798135e72` | yes                | `faster-whisper==1.2.1`       |
| `chatterbox`          | sidecar     | `5de7a54aa4e5e2baadb0182dde554908b48b85c2` | `ab55923c27757c90cfcc407baa57dc25a7d25217` | 1 commit, 2026-07-21 to 2026-11-04; behind 0     | unchanged `4248e910a928` | yes                | none                          |
| `paddleocr`           | sidecar     | `2661c7c0ef5c613e8f93c6e93b2e052399f0f854` | `5cf92330404ea5860077b488557bdce2268e980e` | 3 commits, 2026-07-22 to 2026-12-03; behind 0    | unchanged `3840c5c0c61c` | yes                | none                          |

"Head commit signed" is GitHub's `verification.verified` flag for the new head. It is `no` for `mini-swe-agent`, whose head is an unsigned maintainer merge commit; the old pin was not checked for a signature either, and the entry stays at `mini-swe-agent==2.4.6`.

### pr-agent: repository transferred

`qodo-ai/pr-agent` now redirects to `The-PR-Agent/pr-agent`. It is the same repository (GitHub repository id 662766482, created 2023-07-05), history is linear from the old pin (1667 commits ahead, 0 behind) and the MIT license file is byte-identical. The upstream README states that Qodo donated the project to the community and that it now lives in the PR-Agent organization. The manifest `repository` and `source` fields are updated to the current name so the pin does not depend on a redirect from an organization that no longer owns the repository. The new owner is a community organization that GitHub does not mark as verified; the old owner was. The entry stays `reference` posture with no package, so nothing from it is installed or executed.

## Held at the old pin (1): serena

`oraios/serena` stays at `946ad9817875cbf46b308423296c33eb65e3e728` with license digest `16017e50562bb112006f6f32d17ca989e0e573b011bd6790b642018b1c195b0c`.

Upstream head is `ea2578fd3a9e4c6e4ecd6ecabca5b303a5621950` (370 commits ahead, 0 behind) and its `LICENSE` digest is `6239f4be78ccff409aedfbce88ac89b26f488f76aac7ab199fb6876dc7fdeb4c`. The license changed in substance, in upstream commit `6707cd9b7efbaea1435fb7bfd7ff20d4b5916983` (2026-09-14, "Introduce component-based licensing: Serena GPL-3.0-or-later, SolidLSP MIT"):

- Old `LICENSE`: the standard MIT License text, "Copyright (c) 2025 Oraios AI", 21 lines.
- New `LICENSE`: a "Serena Licensing Overview". SolidLSP (`src/solidlsp/`, `test/solidlsp/`, `test/resources/`) remains MIT. The Serena application (`src/serena/`, `src/interprompt/`, `scripts/`, `test/serena/`, `docs/` and everything else) is GPL-3.0-or-later, and the combined `serena-agent` distribution is stated to be GPL-3.0-or-later as a whole. New files: `LICENSES/MIT.txt`, `LICENSES/GPL-3.0-or-later.txt`, `CLA.md`. Upstream `pyproject.toml` now declares `license = "GPL-3.0-or-later"`.
- Upstream states the change is not retroactive: the last MIT release is v1.7.0 and the last MIT commit is `74c38a65f03fc0764d7ee4b3016ef6a07572ed64` (tag `mit-final`).

GPL-3.0-or-later is not in this manifest's `policy.allowedLicenses` (MIT, Apache-2.0), and Serena is `integrated` posture, so the head cannot be adopted by a pin refresh. The held pin is on the MIT side of the cutoff: `946ad981` is an ancestor of `mit-final` (the tag is 50 commits ahead, 0 behind), and the installed package `serena-agent==1.6.1` predates v1.7.0.

Consequence: the online validator keeps reporting two serena lines (HEAD drift and license digest changed), so the `upstream-drift` gate stays red until a decision is taken on Serena. The choices are an owner or policy decision and are not made here: stay on the MIT line and stop tracking the default-branch head for this entry, accept GPL-3.0-or-later for this component, or replace Serena.

## Unchanged (3)

`qwen-agent`, `aider` and `qwen3-vl` had not moved; head and license digest still match.

## Limits

- The validator tracks each default-branch head, and several of these repositories receive commits daily (the `qwen-code` head moved three times in the hour this review was being prepared, so that entry already trails the head). The re-pinned entries will drift again within hours to days of this snapshot. Making the gate durable needs a change to what the gate tracks, which is outside a pin refresh.
- Dependency audit and regression-suite gates of the tick are not affected by this change.
