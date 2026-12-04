# Proof-DAG JSON Database Schema (`schemaVersion: 1`)

Open a local JSON file in `index.html` using **Open JSON…** or drag-and-drop. Opening another file replaces the displayed DAG.

## Top-Level Object

```json
{
  "schemaVersion": 1,
  "meta": {
    "title": "Full Paper Title (supports $KaTeX$)",
    "shortTitle": "Compact Topbar Title (optional)",
    "authors": "Optional author list",
    "source": "Optional source path or arXiv/DOI reference",
    "mainTheoremIds": ["thm-main"]
  },
  "sections": [
    { "id": "foundations", "label": "1. Foundations", "color": "#0f766e" },
    { "id": "main", "label": "2. Main Result", "color": "#be123c" }
  ],
  "kinds": {},
  "images": [],
  "nodes": [
    {
      "id": "def-widget",
      "kind": "definition",
      "section": "foundations",
      "ref": "Sec. 2",
      "title": "Widget Structure",
      "deps": [],
      "statement": "A *widget* is a pair $(X, d)$ with $d^2=0$."
    },
    {
      "id": "thm-main",
      "kind": "theorem",
      "section": "main",
      "ref": "Thm. 1.1",
      "title": "Main Theorem on Widgets",
      "deps": ["def-widget"],
      "statement": "Every finite widget satisfies $\\dim H(X)\\ge 0$.",
      "proof": "Immediate from `def-widget` since $d^2=0$."
    }
  ]
}
```

## Field Reference

### `meta` (object, required)

| Field            | Type     | Required | Notes                                                                                                                                |
| ---------------- | -------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `title`          | string   | yes      | Full title of the paper (may include `$...$` KaTeX).                                                                                 |
| `shortTitle`     | string   | no       | Shorter header title; defaults to `title`.                                                                                           |
| `mainTheoremIds` | string[] | no       | Existing node IDs of the main theorems, in navigation order. The viewer highlights all listed nodes and initially selects the first. |
| `authors`        | string   | no       | Optional metadata.                                                                                                                   |
| `source`         | string   | no       | Optional path/citation to the source paper.                                                                                          |

For multiple main theorems, use e.g. `"mainTheoremIds": ["thm-existence", "thm-uniqueness"]`. Omit the field or use `[]` when the paper has no designated main theorem. Older files may supply a single `mainTheoremId` string. The list takes precedence when both fields are present.

### `sections` (array of objects, required)

Defines section order (used for filter chips and horizontal layout tie-breaking):

- `id` (string, required): Slug matching `node.section`.
- `label` (string, required): Display label, e.g. `"1. Foundations"`.
- `color` (string, optional): Hex color for node stripe & section badge (auto-assigned from palette if omitted).

### `kinds` (object, optional)

Overrides or extends the built-in statement kinds supported natively by `index.html`:
`definition`, `external`, `axiom`, `lemma`, `claim`, `proposition`, `corollary`, `theorem`, `conjecture`, `remark`.

Each entry may specify `{ "label": "Lem", "full": "Lemma", "bg": "#dbeafe", "fg": "#1d4ed8", "dashed": false }`. Omit `kinds` if standard kinds suffice.

### `images` (array of objects, optional)

| Field   | Type   | Required | Notes                                                                                                                               |
| ------- | ------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `id`    | string | yes      | Unique figure ID matching `^[a-z0-9][a-z0-9-]*$`.                                                                                   |
| `src`   | string | yes      | Base64 data URL for a PNG, JPEG, or WebP image.                                                                                     |
| `title` | string | no       | Caption shown below a standalone figure, or a tooltip for an inline image. A Markdown image title overrides it for that occurrence. |

Reference a titled figure with `![](image:fig-2a)` in statements and proofs. The viewer uses the title as the default alt text. Omit `images` or use `[]` when the paper has no embedded figures.

To embed a cropped `fig-2a.png`, add its bytes to the database object before writing the JSON.

```python
import base64
from pathlib import Path

encoded = base64.b64encode(Path("fig-2a.png").read_bytes()).decode("ascii")
dag.setdefault("images", []).append({
    "id": "fig-2a",
    "src": "data:image/png;base64," + encoded,
    "title": "Figure 2(a). Edge boundary of S",
})
```

Place the image in a `statement` or `proof` with Markdown image syntax. A separate paragraph works well for a full diagram.

```json
"statement": "The dashed edges in Figure 2(a) form the boundary of $S$.\n\n![](image:fig-2a)"
```

Supply alt text in the brackets only when the figure has no title or the reader needs a detail the title omits, e.g. `![Two dashed edges cross the boundary of S.](image:fig-2a)`. Cite prerequisite nodes in the surrounding Markdown. Figure IDs reference entries in `images` and do not create dependency edges.

### `nodes` (array of objects, required)

| Field       | Type           | Required | Notes                                                                                                          |
| ----------- | -------------- | -------- | -------------------------------------------------------------------------------------------------------------- |
| `id`        | string         | yes      | Unique slug matching `^[a-z0-9][a-z0-9-]*$`. Prefix by kind (`def-`, `ext-`, `lem-`, `prop-`, `cor-`, `thm-`). |
| `kind`      | string         | yes      | One of the built-in or custom kinds.                                                                           |
| `section`   | string         | yes      | Must match an `id` in `sections`.                                                                              |
| `ref`       | string         | no       | Location in paper, e.g. `"Sec. 3, Lem. 3.2"`.                                                                  |
| `title`     | string         | yes      | Concise title (ideally <= 60 chars); supports `$...$` KaTeX.                                                   |
| `deps`      | string[]       | yes      | Direct prerequisite node IDs. This set must equal the node IDs cited across `statement` and `proof`.           |
| `statement` | string         | yes      | Concise statement written in pure Markdown.                                                                    |
| `proof`     | string \| null | no       | Concise faithful proof written in pure Markdown. Omit or set `null` for definitions and external results.      |

## Formatting & KaTeX Rules

- **Delimiters**: Use `$...$` for inline math and `$$...$$` for display math.
- Cite a prerequisite using its exact ID in a Markdown code span, e.g. `` `def-widget` ``. Every ID in `deps` must be cited in the node’s `statement` or `proof`, and every node ID cited in either field must appear in `deps`.
- **No custom LaTeX macros**: Expand paper-specific macros (e.g. write `\\mathbb{F}` instead of `\\F`, `\\operatorname{Tr}` instead of `\\Tr`, `\\mathbf{1}` instead of `\\bf1`).
- **Valid JSON escaping**: Escape every LaTeX backslash as `\\` inside JSON strings.
