# Third-party agent skills

Everything under `.agents/skills/` is an unmodified copy of [mattpocock/skills](https://github.com/mattpocock/skills) at the commit pinned in [`skills-lock.json`](../skills-lock.json). `.claude/skills/` holds symlinks to the same directories.

These files are Copyright (c) 2026 Matt Pocock and stay under the MIT License in [`LICENSE.mattpocock-skills`](LICENSE.mattpocock-skills); OpenSkyframe's AGPL-3.0 licence covers the rest of the repository. Part of `skills/pr/SKILL.md` is reproduced from the [humanlayer/humanlayer](https://github.com/humanlayer/humanlayer) `show-me` skill, as credited in [`skills/pr/CREDITS.md`](skills/pr/CREDITS.md). That excerpt stays under the Apache License 2.0, whose full text is in [`LICENSE.humanlayer`](LICENSE.humanlayer); [`NOTICE.humanlayer`](NOTICE.humanlayer) is an unmodified copy of that repository's `NOTICE` file.

Change a skill upstream or through the installer that owns `skills-lock.json`, so the copies here keep matching the lock.
