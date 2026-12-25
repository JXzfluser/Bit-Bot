# Project Agents.md Guide

This is a [MoonBit](https://docs.moonbitlang.com) project.

You can browse and install extra skills here:
<https://github.com/moonbitlang/skills>

## Project Structure

- MoonBit packages are organized per directory; each directory contains a
  `moon.pkg` file listing its dependencies. Each package has its files and
  blackbox test files (ending in `_test.mbt`) and whitebox test files (ending in
  `_wbtest.mbt`).

- In the toplevel directory, there is a `moon.mod` file listing module
  metadata.

## Coding convention

- MoonBit code is organized in block style, each block is separated by `///|`,
  the order of each block is irrelevant. In some refactorings, you can process
  block by block independently.

- Try to keep deprecated blocks in file called `deprecated.mbt` in each
  directory.

## Architecture and startup red lines (ADR 0016)

Read `docs/architecture-health.md` and `docs/adr/0016-startup-performance-and-architecture-ratchet.md`
before touching `hosts/desktop/` or `hosts/shared/`.

- Keep startup free of compilation: `bootBanner()` must not spawn `moon`/kernel, and
  `warmKernel()` must stay after `createWindow()` (deferred, not blocking first paint).
- Do not add `ipcRenderer.sendSync` or other sync IPC; `preload.js` must stay at ≤ 1
  (target 0).
- Do not grow the known giant files (`hosts/desktop/index.html` inline scripts,
  `hosts/desktop/main.js`, `hosts/shared/host_ffi.js`, `hosts/desktop/product_surface.js`,
  `hosts/shared/runtime_server.js`). Split into a module first.
- No copy-pasted init blocks; keep one log-tee block in `main.js`.
- Run `node scripts/prove_architecture_health.js` with the other desktop gates; baselines
  only go down and must be lowered when a refactor shrinks the files.
- Keep existing proofs green when touching `bootBanner` / `scripts/start-desktop.sh`:
  `scripts/prove_app_identity.js` (ID-19/ID-20) and `scripts/prove_desktop_start.js` (DS-01..DS-10).

## UI / UX（强制走 Skill）

- Before changing any layout, style, or visible surface under `hosts/desktop/` (content studio,
  chat, sidebar, dialogs, settings, empty/restricted/error states), read
  `harness/skills/botark-design/SKILL.md` and follow its workflow. Do not invent a new visual
  language ad hoc; reuse its tokens, layout skeleton, component recipes, and motion rules.
- Before delivery, run `node harness/skills/botark-design/scripts/audit_style.js <changed css>`
  and the UI checklist in `harness/skills/botark-design/references/checklist.md`.
- When borrowing architecture ideas, use `harness/skills/botark-design/references/architecture.md`
  as reference only; the red lines above and ADR 0016 still win.

## Tooling

- `moon fmt` is used to format your code properly.

- `moon ide` provides project navigation helpers like `peek-def`, `outline`, and
  `find-references`. See $moonbit-agent-guide for details.

- `moon info` is used to update the generated interface of the package, each
  package has a generated interface file `.mbti`, it is a brief formal
  description of the package. If nothing in `.mbti` changes, this means your
  change does not bring the visible changes to the external package users, it is
  typically a safe refactoring.

- In the last step, run `moon info && moon fmt` to update the interface and
  format the code. Check the diffs of `.mbti` file to see if the changes are
  expected.

- Run `moon test` to check tests pass. MoonBit supports snapshot testing; when
  changes affect outputs, run `moon test --update` to refresh snapshots.

- Prefer `assert_eq` or `assert_true(pattern is Pattern(...))` for results that
  are stable or very unlikely to change. For snapshot tests that record
  structured debugging output, derive `Debug` and use `debug_inspect`, rather
  than deriving `Show` for debugging. For solid, well-defined results (e.g.
  scientific computations), prefer assertion tests. You can use
  `moon coverage analyze > uncovered.log` to see which parts of your code are
  not covered by tests.
