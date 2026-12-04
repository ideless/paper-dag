#!/usr/bin/env python3
# /// script
# dependencies = ["markdown-it-py==3.0.0", "mdit-py-plugins==0.4.2"]
# ///
"""Validate a proof-dependency DAG JSON database for index.html."""

from __future__ import annotations

import base64
import binascii
import json
import re
import sys
from collections import deque
from pathlib import Path

from markdown_it import MarkdownIt
from mdit_py_plugins.texmath import texmath_plugin

# Expose raw HTML tokens for validation and keep escaped dollars separate from prose.
MARKDOWN = MarkdownIt("default", {"html": True}).use(texmath_plugin).disable("text_join")
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]*$")
DISPLAY_MATH_RE = re.compile(r"\$\$[\s\S]*?\$\$")
IMAGE_PREFIX_RE = re.compile(r"data:image/(png|jpeg|webp);base64,")


def valid_image(source: object) -> bool:
    prefix = IMAGE_PREFIX_RE.match(source) if isinstance(source, str) else None
    if not prefix:
        return False
    try:
        data = base64.b64decode(source[prefix.end():], validate=True)
    except (ValueError, binascii.Error):
        return False
    if prefix[1] == "png":
        return data.startswith(b"\x89PNG\r\n\x1a\n")
    if prefix[1] == "jpeg":
        return data.startswith(b"\xff\xd8\xff")
    return data.startswith(b"RIFF") and data[8:12] == b"WEBP"


def check_balanced_math(text: str) -> list[str]:
    issues: list[str] = []
    if not text:
        return issues
    if text.count("$$") % 2 != 0:
        issues.append("unbalanced $$ display-math delimiter")
        return issues
    stripped = DISPLAY_MATH_RE.sub("", text)
    # Count unescaped single $
    singles = len(re.findall(r"(?<!\\)\$", stripped))
    if singles % 2 != 0:
        issues.append("unbalanced $ inline-math delimiter")
    return issues


def inspect_markdown(source: str, image_titles: dict[str, str]) -> tuple[set[str], list[str]]:
    citations: set[str] = set()
    issues: list[str] = []
    prose = []
    has_html = False
    for block in MARKDOWN.parse(source):
        if block.type == "html_block":
            has_html = True
        in_link = False
        for token in block.children or []:
            if token.type in ("link_open", "link_close"):
                in_link = token.type == "link_open"
            elif token.type == "html_inline":
                has_html = True
            elif token.type == "image" and token.attrGet("src").startswith("image:"):
                image_id = token.attrGet("src")[6:]
                if image_id not in image_titles:
                    issues.append(f"unknown embedded image '{image_id}'")
                elif not (token.content.strip() or (token.attrGet("title") or "").strip() or image_titles[image_id]):
                    issues.append(f"embedded image '{image_id}' needs a title or descriptive alt text")
            elif token.type == "code_inline" and not in_link:
                citations.add(token.content)
            elif token.type == "text":
                prose.append(token.content)

    issues.extend(check_balanced_math(" ".join(prose)))
    if has_html:
        issues.append("use Markdown formatting in place of raw HTML")
    return citations, issues


def validate(path: Path) -> int:
    errors: list[str] = []
    warnings: list[str] = []

    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        print(f"ERROR: Could not parse JSON ({path}): {exc}", file=sys.stderr)
        return 1

    if not isinstance(data, dict):
        print("ERROR: Top-level JSON value must be an object.", file=sys.stderr)
        return 1

    meta = data.get("meta")
    if not isinstance(meta, dict):
        errors.append("Missing or invalid 'meta' object.")
        meta = {}

    if not meta.get("title"):
        errors.append("Missing 'meta.title'.")
    images = data.get("images", [])
    image_titles: dict[str, str] = {}
    if not isinstance(images, list):
        errors.append("'images' must be an array of objects.")
        images = []
    for idx, image in enumerate(images):
        image_id = image.get("id") if isinstance(image, dict) else None
        if not isinstance(image_id, str) or not SLUG_RE.fullmatch(image_id):
            errors.append(f"images[{idx}] must be an object with a lowercase slug ID.")
            continue
        if image_id in image_titles:
            errors.append(f"Duplicate image ID '{image_id}'.")
        if not valid_image(image.get("src")):
            errors.append(f"Image '{image_id}' needs a base64 PNG, JPEG or WebP data URL in 'src'.")
        title = image.get("title", "")
        if not isinstance(title, str):
            errors.append(f"Image '{image_id}' must have a string title when supplied.")
            title = ""
        image_titles[image_id] = title.strip()
    sections = data.get("sections")
    section_ids: set[str] = set()
    if not isinstance(sections, list) or not sections:
        errors.append("Missing or empty 'sections' array.")
    else:
        for idx, sec in enumerate(sections):
            if not isinstance(sec, dict) or not sec.get("id"):
                errors.append(f"sections[{idx}] must be an object with an 'id'.")
                continue
            sid = sec["id"]
            if sid in section_ids:
                errors.append(f"Duplicate section id: '{sid}'.")
            section_ids.add(sid)

    nodes = data.get("nodes")
    if not isinstance(nodes, list) or not nodes:
        errors.append("Missing or empty 'nodes' array.")
        nodes = []

    node_map: dict[str, dict] = {}
    for idx, node in enumerate(nodes):
        if not isinstance(node, dict):
            errors.append(f"nodes[{idx}] must be an object.")
            continue
        nid = node.get("id")
        if not isinstance(nid, str) or not SLUG_RE.match(nid):
            errors.append(f"nodes[{idx}] has invalid id: {nid!r} (expected lowercase slug).")
            continue
        if nid in node_map:
            errors.append(f"Duplicate node id: '{nid}'.")
            continue
        node_map[nid] = node

        for req in ("kind", "section", "title", "statement"):
            if not node.get(req) or not isinstance(node.get(req), str):
                errors.append(f"Node '{nid}' missing required string field '{req}'.")

        sec = node.get("section")
        if section_ids and sec not in section_ids:
            errors.append(f"Node '{nid}' references undeclared section '{sec}'.")

        deps = node.get("deps")
        if not isinstance(deps, list):
            errors.append(f"Node '{nid}' must have a 'deps' array.")

        title = node.get("title")
        if isinstance(title, str):
            for issue in check_balanced_math(title):
                errors.append(f"Node '{nid}' (title): {issue}.")

    if "mainTheoremIds" in meta:
        main_ids = meta["mainTheoremIds"]
        if not isinstance(main_ids, list):
            errors.append("meta.mainTheoremIds must be an array of node ids.")
        else:
            for idx, main_id in enumerate(main_ids):
                if not isinstance(main_id, str) or main_id not in node_map:
                    errors.append(f"meta.mainTheoremIds[{idx}] must reference an existing node id.")
    elif "mainTheoremId" in meta:
        main_id = meta["mainTheoremId"]
        if not isinstance(main_id, str) or main_id not in node_map:
            errors.append("meta.mainTheoremId must reference an existing node id.")

    # Build graph and validate edges
    out_adj: dict[str, list[str]] = {nid: [] for nid in node_map}
    in_adj: dict[str, list[str]] = {nid: [] for nid in node_map}
    edges: list[tuple[str, str]] = []

    for nid, node in node_map.items():
        deps = node.get("deps") if isinstance(node.get("deps"), list) else []
        seen_deps: set[str] = set()
        for dep in deps:
            if dep == nid:
                errors.append(f"Node '{nid}' has a self-dependency.")
                continue
            if dep not in node_map:
                errors.append(f"Node '{nid}' depends on unknown node '{dep}'.")
                continue
            if dep in seen_deps:
                warnings.append(f"Node '{nid}' lists duplicate dependency '{dep}'.")
                continue
            seen_deps.add(dep)
            out_adj[dep].append(nid)
            in_adj[nid].append(dep)
            edges.append((dep, nid))

        cited_nodes: set[str] = set()
        for field in ("statement", "proof"):
            source = node.get(field)
            if not isinstance(source, str):
                if field == "proof" and source is not None:
                    errors.append(f"Node '{nid}' (proof): expected a Markdown string or null.")
                continue
            citations, issues = inspect_markdown(source, image_titles)
            for issue in issues:
                errors.append(f"Node '{nid}' ({field}): {issue}.")
            known_citations = citations.intersection(node_map)
            cited_nodes.update(known_citations)
            for ref_id in sorted(known_citations - seen_deps):
                errors.append(f"Node '{nid}' ({field}) cites '{ref_id}', but '{ref_id}' is not in deps.")

        for dep in sorted(seen_deps - cited_nodes):
            errors.append(
                f"Node '{nid}' lists '{dep}' in deps but never cites it in statement or proof. "
                f"Cite `{dep}` where it is used, or remove the unused edge."
            )

    # Kahn's topological sort (acyclicity check)
    indeg = {nid: len(in_adj[nid]) for nid in node_map}
    q = deque(nid for nid, d in indeg.items() if d == 0)
    topo: list[str] = []
    while q:
        u = q.popleft()
        topo.append(u)
        for v in out_adj[u]:
            indeg[v] -= 1
            if indeg[v] == 0:
                q.append(v)

    is_dag = len(topo) == len(node_map)
    if not is_dag:
        cycle_nodes = sorted(nid for nid in node_map if nid not in set(topo))
        errors.append(f"Graph contains a cycle involving: {', '.join(cycle_nodes)}")

    # Reachability & transitive reduction count
    tr_count = 0
    if is_dag and node_map:
        desc: dict[str, set[str]] = {}
        for u in reversed(topo):
            dset: set[str] = set()
            for v in out_adj[u]:
                dset.add(v)
                dset.update(desc[v])
            desc[u] = dset

        redundant = 0
        for u, v in edges:
            if any(w != v and v in desc[w] for w in out_adj[u]):
                redundant += 1
        tr_count = len(edges) - redundant

    for w in warnings:
        print(f"WARNING: {w}", file=sys.stderr)
    for e in errors:
        print(f"ERROR: {e}", file=sys.stderr)

    if errors:
        print(f"FAILED: {len(errors)} error(s), {len(warnings)} warning(s).", file=sys.stderr)
        return 1

    print(
        f"OK: {len(node_map)} nodes, {len(edges)} direct edges "
        f"({tr_count} in transitive reduction, {len(edges) - tr_count} redundant)."
    )
    return 0


def main() -> int:
    if len(sys.argv) != 2:
        print(f"Usage: {sys.argv[0]} <path/to/dag.json>", file=sys.stderr)
        return 2
    return validate(Path(sys.argv[1]))


if __name__ == "__main__":
    raise SystemExit(main())
