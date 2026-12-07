# Coding standards

For code review. Each standard is a judgement call that tooling leaves to the reviewer; report a breach with the file, the line, and the standard's name.

## Domain language

User-visible copy, identifiers and test names use the [GLOSSARY.md](GLOSSARY.md) terms, as [docs/agents/domain.md](docs/agents/domain.md) requires. Example breach: "Another wall changed this event", where the term is **Wall display**.

## Touch targets

Frequent controls are 48 x 48 CSS px or larger; a smaller one needs a stated reason ([DESIGN.md](docs/product/DESIGN.md) §6 "Proposed design tokens", Touch row; §9 "Touch, accessibility and ambient behavior").

## Accessible names

Each control has an accessible name that tells it apart from its siblings (DESIGN.md §9). Example breach: several disclosures on one screen all named "Details".

## Runtime dependencies

The server runs on Node's built-ins without installing npm packages ([README.md](README.md), introduction). `package.json` keeps development tools in `devDependencies` and has no `dependencies` field.

## Stable wire names

A refactor keeps every name the browser or stored data sees: query parameters, JSON keys, cookie names, storage keys, database columns. Such a name changes only when the ticket asks for it.

## Tests assert the criterion

Every acceptance criterion in the ticket has a test asserting the observable the criterion names, at the moment it names. A criterion covered only by an indirect or later assertion is partial. Example: the criterion says the draft stays in the open editor when LAN access is lost; a test that only reads the field value after reconnect passes with the draft hidden, so it covers the criterion partially.
