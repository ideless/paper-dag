---
name: paper-dag
description: >-
  Extract a mathematical paper (LaTeX, PDF, or Markdown) into an atomic
  proof-dependency DAG JSON database compatible with index.html. Use when asked
  to build a proof dependency graph, statement DAG, or dag.json from a paper.
---

# Paper to Proof-Dependency DAG

Read a mathematical paper and emit a JSON database (`dag.json`) that `index.html` loads and renders as an interactive, KaTeX-formatted proof dependency DAG.

## Required Invariants

Every generated JSON database must satisfy all 5 invariants:

1. **Exact direct dependencies**: Edge `A -> B` (`A` in `B.deps`) exists iff `B` directly uses `A` in its statement or proof. Do not omit direct citations just because they are transitively implied; `index.html` computes the transitive reduction dynamically.
2. **Acyclicity**: The graph is a strict DAG (no cycles, no self-loops).
3. **Atomic short statements**: Split any compound definition, multi-part lemma, or multi-claim proposition into separate atomic nodes (1–3 sentences each). If a statement can be split cleanly into two or more statements, split it.
4. **Complete metadata**: Every node has a succinct meaningful `id`, `kind`, `section`, `title`, `statement`, and an optional `proof` (present for proved results; omitted/`null` for pure definitions and external theorems).
5. **Valid KaTeX math**: Use `$...$` for inline math and `$$...$$` for display math. Expand custom macros into commands supported by KaTeX 0.16.

## Workflow

```
Task Progress:
- [ ] Step 1: Read the entire paper and identify the results and other statements in scope
- [ ] Step 2: Decompose into atomic statements and external dependencies
- [ ] Step 3: Assign succinct IDs, sections, direct deps, statements, and proofs
- [ ] Step 4: Write the JSON database (default: dag.json)
- [ ] Step 5: Validate with scripts/validate_dag.py and fix every error
```

### Step 1: Read the Paper Thoroughly

- Read all source files (`.tex`, `.pdf`, appendices, lemmas).
- Follow the paper's structure. Independent theorems, remarks, side examples, and unused definitions can all appear in the DAG, including as isolated nodes.

### Step 2: Split Aggressively into Atomic Statements

Apply these splitting rules systematically:

- **Multi-part lemmas/propositions**: Give each independently meaningful claim in a multi-part statement its own node. Separate proofs or later uses of individual parts help identify where to split.
- **Setup vs. claim**: Extract shared notation, complexes, or parameter hierarchies into `definition` nodes (`def-*`).
- **External citations**: Represent published theorems imported from other papers as `external` root nodes (`ext-*`, `deps: []`, no `proof`). Keep lemmas that apply an external theorem to the paper's objects as separate `lemma` nodes depending on the `external` node.
- **Hidden sub-lemmas inside long proofs**: Extract self-contained proof steps (e.g., a Chernoff bound, determinant computation, or algebraic identity) into their own short `lemma` nodes.

### Step 3: Author Nodes and Dependencies

- See [schema.md](schema.md) for the exact JSON structure, field types, naming conventions, and KaTeX rules.
- Use lowercase hyphenated IDs prefixed by kind, e.g. `def-*`, `ext-*`, `ax-*`, `lem-*`, `clm-*`, `prop-*`, `cor-*`, `thm-*`.
- Write `statement` and `proof` as pure Markdown strings. At the point of use, cite the prerequisite’s exact ID as a Markdown code span, e.g. `` `def-widget` ``, so the viewer can link to it. Every node ID cited in `statement` or `proof` must appear in `deps`, and every ID in `deps` must be cited in either field.
- When a claim relies on a diagram or other image, extract the original figure or crop it from the rendered paper. Keep the labels, legend, and panel order legible. Add the figure to the [`images` array](schema.md#images-array-of-objects-optional) and insert a Markdown image at the point of use. If the paper gives the figure a title, preserve it in `title`. Use `![](image:figure-id)` to reuse that title. Add alt text only when the title is missing or omits a detail needed for the claim. Keep the paper’s figure or panel reference in the surrounding prose.
- Ensure all backslashes in JSON strings are properly escaped (`\\frac`, `\\mathbb{F}`, `\\otimes`, etc.).

### Step 4: Write and Validate

Write the database to `dag.json` (or the user-specified `.json` path), then run:

```bash
uv run scripts/validate_dag.py dag.json
```

Only finish once `validate_dag.py` exits with status `0` and zero errors. Open `index.html` in a browser, then choose **Open JSON…** or drop the file onto the viewer.

## Additional Resources

- JSON schema, field specification, and minimal example: [schema.md](schema.md)
- Validation script: [scripts/validate_dag.py](scripts/validate_dag.py)
