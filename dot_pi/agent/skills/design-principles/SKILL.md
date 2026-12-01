---
name: design-principles
description: "Full text of the code design principles that every session applies by default (architect, model-the-domain, boundary-discipline, laziness-protocol, minimize-reader-load, make-operations-idempotent, fix-root-causes, test-behavior-not-implementation, prove-it-works and others). Read one when the user names a principle, when a design choice is contested, or when the one-line summary in AGENTS.md is not enough to decide."
---

# Design principles

Adapted from pstack's principle skills (cursor/plugins, MIT, see `LICENSE.pstack`).

The one-line versions are always in context through AGENTS.md and the Plan, Implement, Review and Audit prompts. This skill holds the full text. Read only the file for the principle in question: `references/<name>.md`.

| Principle | Read when |
|---|---|
| `architect` | Starting non-trivial code: sketch two shapes before writing |
| `foundational-thinking` | Choosing core types, data structures, scaffolding order |
| `model-the-domain` | Stateful logic, branchy code, the same shape assumption repeated across files |
| `type-system-discipline` | Designing types or signatures |
| `boundary-discipline` | Wiring validation, error handling, framework adapters |
| `laziness-protocol` | Judging diff size, tempted to add an abstraction or layer |
| `subtract-before-you-add` | Sequencing an addition, refactor or rewrite |
| `minimize-reader-load` | Code that is hard to trace |
| `migrate-callers-then-delete-legacy-apis` | Replacing an internal API |
| `redesign-from-first-principles` | Fitting a new requirement into an existing design |
| `make-operations-idempotent` | Commands, workers, loops that run amid crashes and retries |
| `separate-before-serializing-shared-state` | Concurrent writers to one file, key or state object |
| `fix-root-causes` | Debugging |
| `attack-the-premise` | Two fixes sharing one premise have failed |
| `explain-the-number` | Before trusting or reporting a measurement |
| `test-behavior-not-implementation` | Writing, changing or keeping a test |
| `sequence-verifiable-units` | Multi-step work, stacking commits and PRs |
| `prove-it-works` | Before declaring done |

When you apply a principle, say which decision it changed. A principle cited with no decision behind it was named, not applied.
