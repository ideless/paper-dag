import katex from "katex";
import renderMathInElement from "katex/contrib/auto-render";
import MarkdownIt from "markdown-it";
import texmath from "markdown-it-texmath";

/* ================= BUILT-IN DEFAULTS (PAPER-AGNOSTIC) ================= */

const DEFAULT_SECTION_PALETTE = [
  "#0f766e", "#b45309", "#1d4ed8", "#7c3aed",
  "#047857", "#be123c", "#0369a1", "#a21caf",
  "#4d7c0f", "#c2410c", "#4338ca", "#0e7490"
];

const DEFAULT_KIND_STYLES = {
  definition:  { label: "Def",  full: "Definition",      bg: "#ccfbf1", fg: "#0f766e", dashed: false },
  external:    { label: "Ext",  full: "External Result", bg: "#ffedd5", fg: "#9a3412", dashed: true  },
  axiom:       { label: "Ax",   full: "Axiom",           bg: "#f3f4f6", fg: "#374151", dashed: true  },
  lemma:       { label: "Lem",  full: "Lemma",           bg: "#dbeafe", fg: "#1d4ed8", dashed: false },
  claim:       { label: "Clm",  full: "Claim",           bg: "#e0f2fe", fg: "#0369a1", dashed: false },
  proposition: { label: "Prop", full: "Proposition",     bg: "#ede9fe", fg: "#6d28d9", dashed: false },
  corollary:   { label: "Cor",  full: "Corollary",       bg: "#fce7f3", fg: "#9d174d", dashed: false },
  theorem:     { label: "Thm",  full: "Theorem",         bg: "#ffe4e6", fg: "#be123c", dashed: false },
  conjecture:  { label: "Conj", full: "Conjecture",      bg: "#fef9c3", fg: "#854d0e", dashed: true  },
  remark:      { label: "Rem",  full: "Remark",          bg: "#f1f5f9", fg: "#475569", dashed: false },
};

/* ================= RUNTIME GRAPH STATE ================= */

let SECTIONS_LIST = [];
let SECTIONS_MAP = new Map();
let SECTION_RANK = new Map();
let KIND_STYLES = { ...DEFAULT_KIND_STYLES };
let NODES = [];
let MAIN_IDS = [];

let nodeMap = new Map();
let outAdj = new Map();
let inAdj = new Map();
let ALL_EDGES = [];
let TOPO_ORDER = [];
let IS_DAG = true;
let SINKS = [];
let DESCENDANTS = new Map();
let ANCESTORS = new Map();
let TR_EDGE_COUNT = 0;
let SEARCH_INDEX = new Map();
let SEARCH_MATCHES = [];
let searchMatchIndex = -1;
let navHistory = [];
let navIndex = -1;
let dynamicMinZoom = 0.12;
let minimapVisible = false;
let minimapRaf = 0;
let minimapMap = null;
let lastVisualMatches = new Set();
let lastConeNodes = null;

const NODE_W = 206;
const NODE_H = 66;
let orientation = "TB"; // "TB" or "LR"
let positions = new Map();

const state = {
  selectedId: null,
  hoveredId: null,
  transitiveReduction: false,
  activeSection: null,
  searchQuery: "",
  searchField: "all",
  coneMode: null,
  transform: { x: 40, y: 40, k: 0.65 },
};

const svg = document.getElementById("dag-svg");
const viewport = document.getElementById("viewport");
const edgesLayer = document.getElementById("edges-layer");
const nodesLayer = document.getElementById("nodes-layer");
const canvasPane = document.getElementById("canvas-pane");
const topbarEl = document.getElementById("topbar");
const workspaceEl = document.querySelector(".workspace");
const inspectorEl = document.getElementById("inspector");
const mobileControlsBtn = document.getElementById("btn-mobile-controls");

const mobileMql = window.matchMedia("(max-width: 768px)");
function isMobileLayout() {
  return mobileMql.matches;
}

const SHEET_STOPS = ["peek", "half", "full", "fullscreen"];
let sheetState = "hidden"; // "hidden" | "peek" | "half" | "full" | "fullscreen"
let suppressCanvasClickUntil = 0;

function setSheetState(nextState) {
  sheetState = nextState;
  inspectorEl.style.height = "";
  inspectorEl.dataset.sheet = nextState;
  if (nextState === "fullscreen") setMobileControlsOpen(false);
  scheduleMinimapRender();
}

function getSheetHeights() {
  const vpH = window.innerHeight || workspaceEl.getBoundingClientRect().height;
  const peekH = 82;
  const halfH = Math.min(vpH * 0.65, Math.max(260, vpH * 0.50));
  const fullH = vpH * 0.82;
  const fullscreenH = vpH;
  return { peekH, halfH, fullH, fullscreenH };
}

function getCoveredBottomHeight() {
  if (!isMobileLayout() || sheetState === "hidden") return 0;
  const { peekH, halfH, fullH, fullscreenH } = getSheetHeights();
  if (sheetState === "peek") return peekH;
  if (sheetState === "half") return halfH;
  if (sheetState === "full") return fullH;
  return fullscreenH;
}

function setMobileControlsOpen(open) {
  topbarEl.classList.toggle("controls-open", open);
  mobileControlsBtn.classList.toggle("active", open);
  mobileControlsBtn.setAttribute("aria-expanded", String(open));
}

function updateMobileControlsBadge() {
  const hasActive = state.transitiveReduction || state.searchQuery.trim().length > 0;
  mobileControlsBtn.classList.toggle("has-active", hasActive);
}

const edgeEls = new Map();
const nodeEls = new Map();

/* ================= DATABASE INGESTION & GRAPH ANALYSIS ================= */

let markdown;
let embeddedImages = new Map();

function renderMarkdown(source) {
  if (!markdown) {
    markdown = new MarkdownIt({ html: false }).use(texmath, {
      engine: katex,
      delimiters: "dollars",
      katexOptions: { throwOnError: false, strict: false },
    });
    const renderImage = markdown.renderer.rules.image;
    markdown.renderer.rules.image = (tokens, index, options, env, renderer) => {
      const token = tokens[index];
      const source = token.attrGet("src");
      if (source.startsWith("image:")) {
        const id = source.slice(6);
        const image = embeddedImages.get(id);
        if (!image) return escapeHtml(`[Missing image: ${token.content || id}]`);
        token.attrSet("src", image.src);
        const title = token.attrGet("title")?.trim() || image.title?.trim();
        if (title) {
          token.attrSet("title", title);
          if (!token.content.trim()) {
            token.attrSet("alt", title);
            return renderer.renderToken(tokens, index, options);
          }
        }
      }
      return renderImage(tokens, index, options, env, renderer);
    };
    markdown.core.ruler.push("standalone_figures", ({ tokens }) => {
      for (let i = 0; i < tokens.length; i++) {
        if (tokens[i].type !== "paragraph_open") continue;
        const inline = tokens[i + 1];
        const children = inline.children;
        const linked = children.length === 3 && children[0].type === "link_open" && children[2].type === "link_close";
        const image = linked ? children[1] : children[0];
        if ((!linked && children.length !== 1) || image.type !== "image") continue;

        tokens[i].tag = tokens[i + 2].tag = "figure";
        tokens[i].hidden = tokens[i + 2].hidden = false;
        inline.type = "figure_content";
        inline.meta = { image };
      }
    });
    markdown.renderer.rules.figure_content = (tokens, index, options, env, renderer) => {
      const { children, meta } = tokens[index];
      const content = renderer.renderInline(children, options, env);
      const title = meta.image.attrGet("title");
      return title ? `${content}<figcaption>${escapeHtml(title)}</figcaption>` : content;
    };
  }
  return markdown.render(source);
}

function bindNodeJumps(container, onJump) {
  for (const code of container.querySelectorAll(".markdown-body code")) {
    const id = code.textContent;
    if (!nodeMap.has(id) || code.closest("pre, a")) continue;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "node-cite";
    button.textContent = id;
    button.dataset.jump = id;
    button.title = stripMathDelimiters(nodeMap.get(id).title);
    code.replaceWith(button);
  }

  container.onclick = event => {
    if (event.target.closest("a")) return;
    const target = event.target.closest("[data-jump]");
    if (target) onJump(target.dataset.jump);
  };
}

function getKindStyle(kind) {
  if (KIND_STYLES[kind]) return KIND_STYLES[kind];
  const label = String(kind || "Stmt").slice(0, 4);
  const full = String(kind || "Statement").replace(/^\w/, c => c.toUpperCase());
  return { label, full, bg: "#f1f5f9", fg: "#334155", dashed: false };
}

function getSectionMeta(secId) {
  return SECTIONS_MAP.get(secId) || { id: secId || "default", label: secId || "General", color: "#475569" };
}

function loadDatabase(rawDb, sourceLabel = "") {
  if (!rawDb || !Array.isArray(rawDb.nodes) || rawDb.nodes.length === 0) {
    throw new Error("Invalid JSON database: expected a non-empty 'nodes' array.");
  }

  if (rawDb.nodes.some(n => !n || !n.id ||
      (n.statement != null && typeof n.statement !== "string") ||
      (n.proof != null && typeof n.proof !== "string"))) {
    throw new Error("Each node needs an ID and its text must be Markdown strings.");
  }
  if (rawDb.sections && Object.values(rawDb.sections).some(s => !s || typeof s !== "object")) {
    throw new Error("Each section must be an object.");
  }
  if (rawDb.meta != null && typeof rawDb.meta !== "object") {
    throw new Error("Expected a metadata object.");
  }

  const { images = [] } = rawDb;
  if (!Array.isArray(images)) {
    throw new Error("Expected 'images' to be an array of objects.");
  }
  const imagesById = new Map();
  for (const [index, image] of images.entries()) {
    if (typeof image?.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(image.id)) {
      throw new Error(`images[${index}] must be an object with a lowercase slug ID.`);
    }
    if (imagesById.has(image.id)) throw new Error(`Duplicate image ID '${image.id}'.`);
    if (typeof image.src !== "string" ||
        !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(image.src)) {
      throw new Error(`Image '${image.id}' needs a base64 PNG, JPEG or WebP data URL in 'src'.`);
    }
    if ("title" in image && typeof image.title !== "string") {
      throw new Error(`Image '${image.id}' must have a string title when supplied.`);
    }
    imagesById.set(image.id, image);
  }
  embeddedImages = imagesById;

  NODES = rawDb.nodes.map(n => ({
    id: String(n.id),
    kind: String(n.kind || "lemma").toLowerCase(),
    section: String(n.section || "general"),
    ref: n.ref ? String(n.ref) : "",
    title: String(n.title || n.id),
    deps: Array.isArray(n.deps) ? n.deps.map(String) : [],
    statement: n.statement ?? "",
    proof: n.proof ?? "",
  }));

  // Kinds (merge built-in defaults with any custom kinds in JSON)
  KIND_STYLES = { ...DEFAULT_KIND_STYLES };
  if (rawDb.kinds && typeof rawDb.kinds === "object") {
    for (const [k, v] of Object.entries(rawDb.kinds)) {
      KIND_STYLES[k.toLowerCase()] = { ...getKindStyle(k), ...v };
    }
  }

  // Sections (normalize array or object; auto-generate if omitted)
  SECTIONS_LIST = [];
  if (Array.isArray(rawDb.sections)) {
    rawDb.sections.forEach((s, idx) => {
      SECTIONS_LIST.push({
        id: String(s.id),
        label: String(s.label || s.id),
        color: s.color || DEFAULT_SECTION_PALETTE[idx % DEFAULT_SECTION_PALETTE.length],
      });
    });
  } else if (rawDb.sections && typeof rawDb.sections === "object") {
    Object.entries(rawDb.sections).forEach(([id, s], idx) => {
      SECTIONS_LIST.push({
        id,
        label: String(s.label || id),
        color: s.color || DEFAULT_SECTION_PALETTE[idx % DEFAULT_SECTION_PALETTE.length],
      });
    });
  }
  // Ensure every section referenced by a node is registered
  const knownSecIds = new Set(SECTIONS_LIST.map(s => s.id));
  for (const n of NODES) {
    if (!knownSecIds.has(n.section)) {
      knownSecIds.add(n.section);
      SECTIONS_LIST.push({
        id: n.section,
        label: n.section,
        color: DEFAULT_SECTION_PALETTE[SECTIONS_LIST.length % DEFAULT_SECTION_PALETTE.length],
      });
    }
  }
  SECTIONS_MAP = new Map(SECTIONS_LIST.map(s => [s.id, s]));
  SECTION_RANK = new Map(SECTIONS_LIST.map((s, idx) => [s.id, idx]));

  // Build graph adjacency: edge A -> B iff B depends on A
  nodeMap = new Map(NODES.map(n => [n.id, n]));
  outAdj = new Map(NODES.map(n => [n.id, []]));
  inAdj = new Map(NODES.map(n => [n.id, []]));
  ALL_EDGES = [];

  for (const n of NODES) {
    const seen = new Set();
    for (const dep of n.deps) {
      if (!nodeMap.has(dep) || dep === n.id || seen.has(dep)) continue;
      seen.add(dep);
      outAdj.get(dep).push(n.id);
      inAdj.get(n.id).push(dep);
      ALL_EDGES.push({ source: dep, target: n.id, id: `${dep}-->${n.id}`, redundant: false });
    }
  }

  // Topological sort (Kahn)
  const indeg = new Map(NODES.map(n => [n.id, inAdj.get(n.id).length]));
  const queue = [];
  for (const n of NODES) if (indeg.get(n.id) === 0) queue.push(n.id);
  TOPO_ORDER = [];
  for (let qHead = 0; qHead < queue.length; qHead++) {
    const u = queue[qHead];
    TOPO_ORDER.push(u);
    for (const v of outAdj.get(u)) {
      const next = indeg.get(v) - 1;
      indeg.set(v, next);
      if (next === 0) queue.push(v);
    }
  }
  IS_DAG = TOPO_ORDER.length === NODES.length;
  // Append any cycle nodes defensively so layout never crashes
  if (!IS_DAG) {
    const inTopo = new Set(TOPO_ORDER);
    for (const n of NODES) if (!inTopo.has(n.id)) TOPO_ORDER.push(n.id);
  }

  SINKS = NODES.filter(n => outAdj.get(n.id).length === 0).map(n => n.id);
  const meta = rawDb.meta || {};
  const declaredIds = "mainTheoremIds" in meta ? meta.mainTheoremIds : [meta.mainTheoremId];
  MAIN_IDS = Array.isArray(declaredIds)
    ? [...new Set(declaredIds.filter(id => nodeMap.has(id)))]
    : [];
  const mainButton = document.getElementById("btn-main");
  mainButton.hidden = MAIN_IDS.length === 0;
  mainButton.textContent = MAIN_IDS.length > 1 ? "Next Main Theorem" : "Main Theorem";

  // Reachability & exact transitive reduction
  DESCENDANTS = new Map();
  ANCESTORS = new Map();

  for (let i = TOPO_ORDER.length - 1; i >= 0; i--) {
    const u = TOPO_ORDER[i];
    const dset = new Set();
    for (const v of outAdj.get(u)) {
      dset.add(v);
      const dv = DESCENDANTS.get(v);
      if (dv) for (const w of dv) dset.add(w);
    }
    DESCENDANTS.set(u, dset);
  }
  for (const u of TOPO_ORDER) {
    const aset = new Set();
    for (const p of inAdj.get(u)) {
      aset.add(p);
      const ap = ANCESTORS.get(p);
      if (ap) for (const q of ap) aset.add(q);
    }
    ANCESTORS.set(u, aset);
  }

  for (const e of ALL_EDGES) {
    let isRedundant = false;
    for (const w of outAdj.get(e.source)) {
      if (w !== e.target && DESCENDANTS.get(w).has(e.target)) {
        isRedundant = true;
        break;
      }
    }
    e.redundant = isRedundant;
  }
  TR_EDGE_COUNT = ALL_EDGES.filter(e => !e.redundant).length;

  // Update page & header titles dynamically from JSON metadata
  const fullTitle = meta.title || sourceLabel || "Proof Dependency DAG";
  const shortTitle = meta.shortTitle || fullTitle;
  document.title = `${stripMathDelimiters(fullTitle)} — Proof Dependency DAG`;
  const brandEl = document.getElementById("brand-title");
  brandEl.textContent = shortTitle;
  brandEl.title = stripMathDelimiters(fullTitle);
  renderMathIn(brandEl);

  // Precompute lowercase per-field search text once per database load
  SEARCH_INDEX = new Map();
  for (const n of NODES) {
    const ks = getKindStyle(n.kind);
    const id = String(n.id || "").toLowerCase();
    const title = String(n.title || "").toLowerCase();
    const ref = String(n.ref || "").toLowerCase();
    const kind = [n.kind, ks.label, ks.full].filter(Boolean).join(" ").toLowerCase();
    const statement = String(n.statement || "").toLowerCase();
    SEARCH_INDEX.set(n.id, {
      id,
      title,
      ref,
      kind,
      statement,
      all: `${id} ${title} ${ref} ${kind} ${statement}`,
    });
  }

  // Reset transient UI filters & history
  state.selectedId = null;
  state.activeSection = null;
  state.coneMode = null;
  state.hoveredId = null;
  state.searchQuery = "";
  state.searchField = "all";
  SEARCH_MATCHES = [];
  searchMatchIndex = -1;
  navHistory = [];
  navIndex = -1;
  document.getElementById("search-input").value = "";
  const searchFieldEl = document.getElementById("search-field");
  searchFieldEl.value = "all";
  syncSearchFieldWidth(searchFieldEl);
  updateSearchPlaceholder(document.getElementById("search-input"), "all", "Search");
  document.getElementById("search-clear").classList.remove("visible");
  document.getElementById("search-wrap").classList.remove("has-query");
  updateMobileControlsBadge();
  setMobileControlsOpen(false);

  canvasPane.classList.toggle("large-graph", NODES.length >= 40);
  setMinimapVisible(NODES.length >= 25);

  buildSectionChips();
  computeLayout();
  buildGraphDOM();
  updateStats();
  workspaceEl.classList.add("has-graph");
  selectNode(MAIN_IDS[0] ?? SINKS[0] ?? NODES[NODES.length - 1].id, false, { openSheet: false });
  setSheetState("peek");
  fitView();
  document.getElementById("empty-overlay").classList.remove("visible");
  document.getElementById("list-modal").classList.remove("open");
}

function stripMathDelimiters(s) {
  return String(s).replace(/\$+/g, "").replace(/\\[()[\]]/g, "");
}

/* ================= SUGIYAMA ALAP LAYERED LAYOUT ================= */

function computeLayout() {
  const distToSink = new Map();
  for (let i = TOPO_ORDER.length - 1; i >= 0; i--) {
    const u = TOPO_ORDER[i];
    let d = 0;
    for (const v of outAdj.get(u)) {
      d = Math.max(d, (distToSink.get(v) ?? 0) + 1);
    }
    distToSink.set(u, d);
  }
  const maxLayer = Math.max(0, ...distToSink.values());
  const layer = new Map();
  for (const u of TOPO_ORDER) {
    layer.set(u, maxLayer - (distToSink.get(u) ?? 0));
  }

  const layers = Array.from({ length: maxLayer + 1 }, () => []);
  for (const u of TOPO_ORDER) {
    layers[layer.get(u)].push(u);
  }

  for (const row of layers) {
    row.sort((a, b) => {
      const sa = SECTION_RANK.get(nodeMap.get(a).section) ?? 999;
      const sb = SECTION_RANK.get(nodeMap.get(b).section) ?? 999;
      if (sa !== sb) return sa - sb;
      return a.localeCompare(b);
    });
  }

  // Barycenter crossing minimization (cached per layer)
  const posInLayer = new Map();
  const refreshLayerPos = (row) => {
    for (let idx = 0; idx < row.length; idx++) posInLayer.set(row[idx], idx);
  };
  for (const row of layers) refreshLayerPos(row);

  const bcScores = new Map();
  const sortLayerByBarycenter = (row, adjMap) => {
    bcScores.clear();
    for (const u of row) bcScores.set(u, barycenter(adjMap.get(u), posInLayer, u));
    row.sort((a, b) => bcScores.get(a) - bcScores.get(b));
    refreshLayerPos(row);
  };

  for (let iter = 0; iter < 14; iter++) {
    for (let l = 1; l <= maxLayer; l++) sortLayerByBarycenter(layers[l], inAdj);
    for (let l = maxLayer - 1; l >= 0; l--) sortLayerByBarycenter(layers[l], outAdj);
  }

  positions = new Map();
  if (orientation === "TB") {
    const gapX = 28;
    const gapY = 58;
    const maxRowCount = Math.max(1, ...layers.map(r => r.length));
    const totalW = maxRowCount * (NODE_W + gapX) - gapX;
    layers.forEach((row, l) => {
      const rowW = row.length * (NODE_W + gapX) - gapX;
      const startX = (totalW - rowW) / 2;
      const y = l * (NODE_H + gapY);
      row.forEach((u, idx) => {
        positions.set(u, { x: startX + idx * (NODE_W + gapX), y, layer: l });
      });
    });
  } else {
    const gapX = 76;
    const gapY = 22;
    const maxColCount = Math.max(1, ...layers.map(r => r.length));
    const totalH = maxColCount * (NODE_H + gapY) - gapY;
    layers.forEach((row, l) => {
      const colH = row.length * (NODE_H + gapY) - gapY;
      const startY = (totalH - colH) / 2;
      const x = l * (NODE_W + gapX);
      row.forEach((u, idx) => {
        positions.set(u, { x, y: startY + idx * (NODE_H + gapY), layer: l });
      });
    });
  }
}

function barycenter(neighbors, posMap, fallbackId) {
  if (!neighbors || neighbors.length === 0) return posMap.get(fallbackId) ?? 0;
  let sum = 0;
  for (const n of neighbors) sum += (posMap.get(n) ?? 0);
  return sum / neighbors.length;
}

/* ================= RENDERING & INTERACTION ================= */

function renderMathIn(el) {
  if (!el) return;
  renderMathInElement(el, {
    ignoredClasses: ["markdown-body"],
    delimiters: [
      { left: "$$", right: "$$", display: true },
      { left: "\\[", right: "\\]", display: true },
      { left: "$", right: "$", display: false },
      { left: "\\(", right: "\\)", display: false },
    ],
    throwOnError: false,
    strict: false,
  });
}

function edgePathD(u, v) {
  const p1 = positions.get(u);
  const p2 = positions.get(v);
  if (orientation === "TB") {
    const x1 = p1.x + NODE_W / 2;
    const y1 = p1.y + NODE_H;
    const x2 = p2.x + NODE_W / 2;
    const y2 = p2.y;
    const dy = Math.max(36, (y2 - y1) * 0.45);
    const span = p2.layer - p1.layer;
    const bow = span > 2 ? ((x2 >= x1 ? 1 : -1) * Math.min(36, span * 7)) : 0;
    return `M ${x1} ${y1} C ${x1 + bow} ${y1 + dy}, ${x2 + bow} ${y2 - dy}, ${x2} ${y2}`;
  } else {
    const x1 = p1.x + NODE_W;
    const y1 = p1.y + NODE_H / 2;
    const x2 = p2.x;
    const y2 = p2.y + NODE_H / 2;
    const dx = Math.max(40, (x2 - x1) * 0.45);
    const span = p2.layer - p1.layer;
    const bow = span > 2 ? ((y2 >= y1 ? 1 : -1) * Math.min(32, span * 6)) : 0;
    return `M ${x1} ${y1} C ${x1 + dx} ${y1 + bow}, ${x2 - dx} ${y2 + bow}, ${x2} ${y2}`;
  }
}

function buildGraphDOM() {
  edgesLayer.innerHTML = "";
  nodesLayer.innerHTML = "";
  edgeEls.clear();
  nodeEls.clear();

  const NS = "http://www.w3.org/2000/svg";
  const edgeFrag = document.createDocumentFragment();
  const nodeFrag = document.createDocumentFragment();

  for (const e of ALL_EDGES) {
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", edgePathD(e.source, e.target));
    path.setAttribute("class", "edge-path");
    path.setAttribute("marker-end", "url(#arrow-default)");
    path.dataset.source = e.source;
    path.dataset.target = e.target;
    edgeFrag.appendChild(path);
    edgeEls.set(e.id, { el: path, edge: e, marker: "url(#arrow-default)" });
  }

  for (const n of NODES) {
    const p = positions.get(n.id);
    const sec = getSectionMeta(n.section);
    const ks = getKindStyle(n.kind);

    const card = document.createElement("div");
    card.className = [
      "node-g",
      ks.dashed ? "is-dashed" : "",
      MAIN_IDS.includes(n.id) ? "is-main" : "",
    ].filter(Boolean).join(" ");
    card.style.left = `${p.x}px`;
    card.style.top = `${p.y}px`;
    card.style.width = `${NODE_W}px`;
    card.style.height = `${NODE_H}px`;
    card.style.setProperty("--node-accent", sec.color);
    card.dataset.id = n.id;

    card.innerHTML = `
      <span class="node-stripe"></span>
      <div class="node-inner">
        <div class="node-top">
          <span class="node-id">${escapeHtml(n.id)}</span>
          <span class="node-kind-tag" style="background:${ks.bg};color:${ks.fg}">${escapeHtml(ks.label)}</span>
        </div>
        <div class="node-title">${n.title}</div>
      </div>
    `;

    card.addEventListener("click", (ev) => {
      if (Date.now() < suppressCanvasClickUntil) return;
      ev.stopPropagation();
      selectNode(n.id);
    });
    card.addEventListener("pointerenter", (ev) => {
      if (ev.pointerType === "touch") return;
      state.hoveredId = n.id;
      updateGraphVisuals();
    });
    card.addEventListener("pointerleave", (ev) => {
      if (ev.pointerType === "touch") return;
      state.hoveredId = null;
      updateGraphVisuals();
    });

    nodeFrag.appendChild(card);
    nodeEls.set(n.id, card);
  }

  edgesLayer.appendChild(edgeFrag);
  nodesLayer.appendChild(nodeFrag);

  renderMathIn(nodesLayer);
  updateGraphVisuals();
}

function getConeNodes() {
  if (!state.coneMode || !nodeMap.has(state.coneMode.id)) return null;
  const coneNodes = new Set([state.coneMode.id]);
  if (state.coneMode.kind === "ancestors" || state.coneMode.kind === "both") {
    for (const a of ANCESTORS.get(state.coneMode.id)) coneNodes.add(a);
  }
  if (state.coneMode.kind === "descendants" || state.coneMode.kind === "both") {
    for (const d of DESCENDANTS.get(state.coneMode.id)) coneNodes.add(d);
  }
  return coneNodes;
}

let selectMeasureCtx = null;
function syncSearchFieldWidth(selectEl) {
  if (!selectEl) return;
  const opt = selectEl.options[selectEl.selectedIndex];
  const label = opt ? opt.text : "";
  const cs = getComputedStyle(selectEl);
  if (!selectMeasureCtx) {
    selectMeasureCtx = document.createElement("canvas").getContext("2d");
  }
  selectMeasureCtx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const textW = Math.ceil(selectMeasureCtx.measureText(label).width);
  const padL = parseFloat(cs.paddingLeft) || 7;
  const padR = parseFloat(cs.paddingRight) || 17;
  selectEl.style.width = `${textW + padL + padR + 2}px`;
}

function updateSearchPlaceholder(inputEl, field, verb = "Search") {
  inputEl.placeholder = field === "all"
    ? `${verb} id, title, ref, kind, statement…`
    : `${verb} ${field}…`;
}

function nodeMatchesSearch(id, query, field = "all") {
  if (!query) return true;
  const entry = SEARCH_INDEX.get(id);
  if (!entry) return false;
  const hay = entry[field] ?? entry.all;
  return hay.includes(query);
}

function updateSearchNavUI() {
  const wrap = document.getElementById("search-wrap");
  const countEl = document.getElementById("search-count");
  const prevBtn = document.getElementById("search-prev");
  const nextBtn = document.getElementById("search-next");
  const hasQuery = state.searchQuery.trim().length > 0;
  wrap.classList.toggle("has-query", hasQuery);
  if (!hasQuery) return;
  const total = SEARCH_MATCHES.length;
  const selIdx = state.selectedId ? SEARCH_MATCHES.indexOf(state.selectedId) : -1;
  if (selIdx >= 0) searchMatchIndex = selIdx;
  countEl.classList.toggle("zero", total === 0);
  countEl.textContent = total === 0
    ? "0"
    : (searchMatchIndex >= 0 && searchMatchIndex < total ? `${searchMatchIndex + 1}/${total}` : `${total}`);
  prevBtn.disabled = total === 0;
  nextBtn.disabled = total === 0;
}

function jumpSearchMatch(delta) {
  const total = SEARCH_MATCHES.length;
  if (!total) return;
  if (searchMatchIndex < 0 || searchMatchIndex >= total) {
    searchMatchIndex = delta >= 0 ? 0 : total - 1;
  } else {
    searchMatchIndex = (searchMatchIndex + delta + total) % total;
  }
  selectNode(SEARCH_MATCHES[searchMatchIndex], true);
  updateSearchNavUI();
}

function updateGraphVisuals() {
  if (!NODES.length) return;
  const activeFocus = state.hoveredId || state.selectedId;
  const q = state.searchQuery.trim().toLowerCase();

  const matches = new Set();
  SEARCH_MATCHES = [];
  if (q) {
    for (const id of TOPO_ORDER) {
      if (nodeMatchesSearch(id, q, state.searchField)) {
        matches.add(id);
        SEARCH_MATCHES.push(id);
      }
    }
  }
  if (searchMatchIndex >= SEARCH_MATCHES.length) searchMatchIndex = -1;
  lastVisualMatches = matches;
  updateSearchNavUI();

  const coneNodes = getConeNodes();
  lastConeNodes = coneNodes;

  const visibleIn = new Set();
  const visibleOut = new Set();
  if (activeFocus) {
    for (const e of ALL_EDGES) {
      if (state.transitiveReduction && e.redundant) continue;
      if (e.target === activeFocus) visibleIn.add(e.source);
      if (e.source === activeFocus) visibleOut.add(e.target);
    }
  }

  const raisedEdges = [];
  for (const entry of edgeEls.values()) {
    const { el, edge } = entry;
    const hiddenTR = state.transitiveReduction && edge.redundant;
    el.classList.toggle("hidden-tr", hiddenTR);
    if (hiddenTR) continue;

    const isRedStyled = edge.redundant;
    el.classList.toggle("redundant", isRedStyled);
    el.classList.remove("hl-in", "hl-out", "hl-cone", "dimmed");

    let marker = isRedStyled ? "url(#arrow-redundant)" : "url(#arrow-default)";

    if (coneNodes) {
      const inCone = coneNodes.has(edge.source) && coneNodes.has(edge.target);
      if (inCone) {
        if (edge.target === activeFocus) {
          el.classList.add("hl-in");
          marker = "url(#arrow-in)";
          raisedEdges.push(el);
        } else if (edge.source === activeFocus) {
          el.classList.add("hl-out");
          marker = "url(#arrow-out)";
          raisedEdges.push(el);
        } else {
          el.classList.add("hl-cone");
          marker = "url(#arrow-cone)";
        }
      } else {
        el.classList.add("dimmed");
      }
    } else if (state.activeSection) {
      const sA = nodeMap.get(edge.source).section === state.activeSection;
      const sB = nodeMap.get(edge.target).section === state.activeSection;
      if (edge.target === activeFocus) {
        el.classList.add("hl-in");
        marker = "url(#arrow-in)";
        raisedEdges.push(el);
      } else if (edge.source === activeFocus) {
        el.classList.add("hl-out");
        marker = "url(#arrow-out)";
        raisedEdges.push(el);
      } else if (!sA && !sB) {
        el.classList.add("dimmed");
      }
    } else if (activeFocus) {
      if (edge.target === activeFocus) {
        el.classList.add("hl-in");
        marker = "url(#arrow-in)";
        raisedEdges.push(el);
      } else if (edge.source === activeFocus) {
        el.classList.add("hl-out");
        marker = "url(#arrow-out)";
        raisedEdges.push(el);
      } else if (state.hoveredId) {
        el.classList.add("dimmed");
      }
    }

    if (marker !== entry.marker) {
      el.setAttribute("marker-end", marker);
      entry.marker = marker;
    }
  }
  for (const el of raisedEdges) edgesLayer.appendChild(el);

  for (const [id, g] of nodeEls.entries()) {
    const n = nodeMap.get(id);
    g.classList.toggle("selected", id === state.selectedId);
    g.classList.toggle("search-match", q.length > 0 && matches.has(id));

    let dim = false;
    if (coneNodes) {
      dim = !coneNodes.has(id);
    } else if (q.length > 0) {
      dim = !matches.has(id);
    } else if (state.activeSection) {
      dim = n.section !== state.activeSection && id !== state.selectedId;
    } else if (state.hoveredId) {
      dim = id !== state.hoveredId && !visibleIn.has(id) && !visibleOut.has(id);
    }
    g.classList.toggle("dimmed", dim);
  }

  const banner = document.getElementById("cone-banner");
  if (state.coneMode && nodeMap.has(state.coneMode.id)) {
    const label = state.coneMode.kind === "ancestors"
      ? `Ancestors of ${state.coneMode.id} (${ANCESTORS.get(state.coneMode.id).size} prerequisites)`
      : `Descendants of ${state.coneMode.id} (${DESCENDANTS.get(state.coneMode.id).size})`;
    document.getElementById("cone-text").textContent = label;
    banner.classList.add("visible");
  } else {
    banner.classList.remove("visible");
  }

  scheduleMinimapRender();
}

function updateStats() {
  const dot = document.getElementById("status-dot");
  dot.classList.remove("warn", "err");
  if (!IS_DAG) dot.classList.add("err");

  const modeLabel = state.transitiveReduction
    ? `Transitive reduction: ${TR_EDGE_COUNT} edges (hiding ${ALL_EDGES.length - TR_EDGE_COUNT})`
    : `Full DAG: ${ALL_EDGES.length} edges (${TR_EDGE_COUNT} in reduction)`;
  const sinkLabel = SINKS.length === 1 ? `Unique sink: ${SINKS[0]}` : `Sinks (${SINKS.length}): ${SINKS.join(", ")}`;
  const stats = document.getElementById("stats-text");
  stats.textContent = `${NODES.length} statements · ${modeLabel} · ${sinkLabel}`;
  stats.title = stats.textContent;
}

function navigateHistory(delta) {
  const nextIdx = navIndex + delta;
  if (nextIdx < 0 || nextIdx >= navHistory.length) return;
  navIndex = nextIdx;
  selectNode(navHistory[navIndex], true, { fromHistory: true });
}

function selectNode(id, panTo = false, opts = {}) {
  if (!nodeMap.has(id)) return;
  const changed = state.selectedId !== id;
  if (!opts.fromHistory && navHistory[navIndex] !== id) {
    navHistory.splice(navIndex + 1);
    navHistory.push(id);
    if (navHistory.length > 100) navHistory.shift();
    navIndex = navHistory.length - 1;
  }
  state.selectedId = id;
  renderInspector(id);
  if (changed) {
    document.getElementById("inspector-body").scrollTop = 0;
  }
  if (isMobileLayout() && opts.openSheet !== false && (sheetState === "peek" || sheetState === "hidden")) {
    setSheetState("half");
  }
  updateGraphVisuals();
  if (panTo) centerOnNode(id);
}

function renderInspector(id) {
  const n = nodeMap.get(id);
  if (!n) return;
  const sec = getSectionMeta(n.section);
  const ks = getKindStyle(n.kind);

  const metaEl = document.getElementById("ins-meta");
  metaEl.innerHTML = `
    <span class="ins-id">${escapeHtml(n.id)}</span>
    <span class="badge" style="background:${ks.bg};color:${ks.fg}">${escapeHtml(ks.full)}</span>
    <span class="badge" style="background:${sec.color}18;color:${sec.color}">${escapeHtml(sec.label)}</span>
    ${n.ref ? `<span class="ins-ref">${escapeHtml(n.ref)}</span>` : ""}
  `;

  const titleEl = document.getElementById("ins-title");
  titleEl.innerHTML = n.title;

  const ancCount = ANCESTORS.get(id).size;
  const descCount = DESCENDANTS.get(id).size;
  const canBack = navIndex > 0;
  const canFwd = navIndex >= 0 && navIndex < navHistory.length - 1;
  const actionsEl = document.getElementById("ins-actions");
  actionsEl.innerHTML = `
    <span class="ins-nav-group">
      <button class="btn ins-nav-btn" id="act-back" type="button" title="Back in history ([)" aria-label="Previous inspected statement" ${canBack ? "" : "disabled"}>
        <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5"/><polyline points="12 19 5 12 12 5"/></svg>
      </button>
      <button class="btn ins-nav-btn" id="act-fwd" type="button" title="Forward in history (])" aria-label="Next inspected statement" ${canFwd ? "" : "disabled"}>
        <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><polyline points="12 5 19 12 12 19"/></svg>
      </button>
    </span>
    <button class="btn" id="act-center">Center on Canvas</button>
    <button class="btn ${state.coneMode?.id === id && state.coneMode?.kind === "ancestors" ? "active" : ""}" id="act-anc">
      Prerequisites (${ancCount})
    </button>
    ${descCount > 0 ? `<button class="btn ${state.coneMode?.id === id && state.coneMode?.kind === "descendants" ? "active" : ""}" id="act-desc">Descendants (${descCount})</button>` : ""}
  `;
  document.getElementById("act-back").onclick = () => navigateHistory(-1);
  document.getElementById("act-fwd").onclick = () => navigateHistory(1);
  document.getElementById("act-center").onclick = () => {
    if (isMobileLayout()) setSheetState("peek");
    centerOnNode(id);
  };
  document.getElementById("act-anc").onclick = () => {
    state.coneMode = (state.coneMode?.id === id && state.coneMode?.kind === "ancestors")
      ? null : { id, kind: "ancestors" };
    if (isMobileLayout() && state.coneMode && (sheetState === "full" || sheetState === "fullscreen")) {
      setSheetState("half");
    }
    renderInspector(id);
    updateGraphVisuals();
  };
  const descBtn = document.getElementById("act-desc");
  if (descBtn) {
    descBtn.onclick = () => {
      state.coneMode = (state.coneMode?.id === id && state.coneMode?.kind === "descendants")
        ? null : { id, kind: "descendants" };
      if (isMobileLayout() && state.coneMode && (sheetState === "full" || sheetState === "fullscreen")) {
        setSheetState("half");
      }
      renderInspector(id);
      updateGraphVisuals();
    };
  }

  const inEdges = ALL_EDGES.filter(e => e.target === id);
  const outEdges = ALL_EDGES.filter(e => e.source === id);
  const shownIn = state.transitiveReduction ? inEdges.filter(e => !e.redundant) : inEdges;
  const shownOut = state.transitiveReduction ? outEdges.filter(e => !e.redundant) : outEdges;

  const bodyEl = document.getElementById("inspector-body");
  let html = `
    <div class="block-label"><span>Statement</span></div>
    <div class="math-box markdown-body" style="--box-accent:${sec.color}">${renderMarkdown(n.statement)}</div>
  `;

  if (n.proof) {
    html += `
      <details class="proof-details" open>
        <summary>Proof</summary>
        <div class="proof-content markdown-body">${renderMarkdown(n.proof)}<span class="qed">∎</span></div>
      </details>
    `;
  }

  html += `
    <div class="dep-section">
      <div class="block-label">
        <span>Depends On (${shownIn.length}${state.transitiveReduction && inEdges.length !== shownIn.length ? ` of ${inEdges.length}` : ""})</span>
      </div>
      <div class="dep-list">
        ${shownIn.length === 0
          ? `<div class="empty-note">None (foundational / external root)</div>`
          : shownIn.map(e => {
              const targetNode = nodeMap.get(e.source);
              return `<button class="dep-item" data-jump="${escapeHtml(e.source)}">
                <span class="dep-item-id">${escapeHtml(e.source)}</span>
                <span class="dep-item-title">${targetNode.title}</span>
                ${e.redundant ? `<span class="dep-tr-tag" title="Implied transitively by other prerequisites">transitive</span>` : ""}
              </button>`;
            }).join("")}
      </div>
    </div>

    <div class="dep-section">
      <div class="block-label">
        <span>Used By (${shownOut.length}${state.transitiveReduction && outEdges.length !== shownOut.length ? ` of ${outEdges.length}` : ""})</span>
      </div>
      <div class="dep-list">
        ${shownOut.length === 0
          ? `<div class="empty-note">None (sink)</div>`
          : shownOut.map(e => {
              const targetNode = nodeMap.get(e.target);
              return `<button class="dep-item" data-jump="${escapeHtml(e.target)}">
                <span class="dep-item-id">${escapeHtml(e.target)}</span>
                <span class="dep-item-title">${targetNode.title}</span>
                ${e.redundant ? `<span class="dep-tr-tag" title="Implied transitively">transitive</span>` : ""}
              </button>`;
            }).join("")}
      </div>
    </div>
  `;

  bodyEl.innerHTML = html;
  bindNodeJumps(bodyEl, id => selectNode(id, true));

  renderMathIn(titleEl);
  renderMathIn(bodyEl);
}

/* ================= PAN, ZOOM & MINIMAP ================= */

function getMinZoom() {
  return Math.min(isMobileLayout() ? 0.12 : 0.15, dynamicMinZoom);
}

function applyTransform() {
  const { x, y, k } = state.transform;
  viewport.setAttribute("transform", `translate(${x}, ${y}) scale(${k})`);
  nodesLayer.style.transform = `translate(${x}px, ${y}px) scale(${k})`;
  document.getElementById("zoom-label").textContent = `${Math.round(k * 100)}%`;
  canvasPane.classList.toggle("zoom-far", NODES.length >= 30 && k < 0.24);
  scheduleMinimapRender();
}

function getBounds(idIterable = null) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  if (idIterable) {
    for (const id of idIterable) {
      const p = positions.get(id);
      if (!p) continue;
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x + NODE_W);
      maxY = Math.max(maxY, p.y + NODE_H);
    }
  } else {
    for (const p of positions.values()) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x + NODE_W);
      maxY = Math.max(maxY, p.y + NODE_H);
    }
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 1, maxY: 1, w: 1, h: 1 };
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

function fitNodes(idIterable = null) {
  if (!NODES.length) return;
  const rect = canvasPane.getBoundingClientRect();
  const mobile = isMobileLayout();
  const coveredBottom = getCoveredBottomHeight();
  const visH = mobile ? Math.max(120, rect.height - coveredBottom) : rect.height;
  const pad = mobile ? 22 : 42;

  const fullB = getBounds();
  const fullFitK = Math.min((rect.width - pad * 2) / fullB.w, (visH - pad * 2) / fullB.h);
  dynamicMinZoom = Math.max(0.03, Math.min(mobile ? 0.12 : 0.15, fullFitK * 0.8));

  const b = idIterable ? getBounds(idIterable) : fullB;
  const rawK = Math.min((rect.width - pad * 2) / b.w, (visH - pad * 2) / b.h);
  const k = Math.min(1.15, Math.max(dynamicMinZoom, rawK));
  state.transform.k = k;
  state.transform.x = (rect.width - b.w * k) / 2 - b.minX * k;
  state.transform.y = (visH - b.h * k) / 2 - b.minY * k;
  applyTransform();
}

function fitView() {
  fitNodes(null);
}

function isAnyNodeInViewport(idIterable) {
  const rect = canvasPane.getBoundingClientRect();
  const visH = isMobileLayout() ? Math.max(120, rect.height - getCoveredBottomHeight()) : rect.height;
  const { x, y, k } = state.transform;
  const vx1 = -x / k;
  const vy1 = -y / k;
  const vx2 = (rect.width - x) / k;
  const vy2 = (visH - y) / k;
  for (const id of idIterable) {
    const p = positions.get(id);
    if (!p) continue;
    if (p.x + NODE_W >= vx1 && p.x <= vx2 && p.y + NODE_H >= vy1 && p.y <= vy2) return true;
  }
  return false;
}

function setMinimapVisible(visible) {
  minimapVisible = visible;
  const box = document.getElementById("minimap");
  const btn = document.getElementById("btn-minimap");
  box.hidden = !visible || !NODES.length;
  btn.classList.toggle("active", visible);
  btn.setAttribute("aria-pressed", String(visible));
  if (visible && NODES.length) scheduleMinimapRender();
}

function scheduleMinimapRender() {
  if (!minimapVisible || !NODES.length || minimapRaf) return;
  minimapRaf = requestAnimationFrame(() => {
    minimapRaf = 0;
    renderMinimap();
  });
}

function renderMinimap() {
  if (!minimapVisible || !NODES.length) return;
  const box = document.getElementById("minimap");
  const canvas = document.getElementById("minimap-canvas");
  const w = box.clientWidth;
  const h = box.clientHeight;
  if (!w || !h) return;

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const b = getBounds();
  const pad = 8;
  const scale = Math.min((w - pad * 2) / b.w, (h - pad * 2) / b.h);
  const ox = (w - b.w * scale) / 2 - b.minX * scale;
  const oy = (h - b.h * scale) / 2 - b.minY * scale;
  minimapMap = { scale, ox, oy };

  const activeFocus = state.hoveredId || state.selectedId;
  const q = state.searchQuery.trim().length > 0;
  const cone = lastConeNodes;

  // Background edges (skip full pass only if extremely dense)
  if (ALL_EDGES.length <= 1500) {
    ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    for (const e of ALL_EDGES) {
      if (state.transitiveReduction && e.redundant) continue;
      const p1 = positions.get(e.source);
      const p2 = positions.get(e.target);
      if (!p1 || !p2) continue;
      ctx.moveTo(ox + (p1.x + NODE_W / 2) * scale, oy + (p1.y + NODE_H / 2) * scale);
      ctx.lineTo(ox + (p2.x + NODE_W / 2) * scale, oy + (p2.y + NODE_H / 2) * scale);
    }
    ctx.stroke();
  }

  // Highlighted edges around focus
  if (activeFocus) {
    for (const e of ALL_EDGES) {
      if (state.transitiveReduction && e.redundant) continue;
      if (e.target !== activeFocus && e.source !== activeFocus) continue;
      const p1 = positions.get(e.source);
      const p2 = positions.get(e.target);
      if (!p1 || !p2) continue;
      ctx.strokeStyle = e.target === activeFocus ? "#1d4ed8" : "#059669";
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(ox + (p1.x + NODE_W / 2) * scale, oy + (p1.y + NODE_H / 2) * scale);
      ctx.lineTo(ox + (p2.x + NODE_W / 2) * scale, oy + (p2.y + NODE_H / 2) * scale);
      ctx.stroke();
    }
  }

  // Nodes
  const nw = Math.max(2.5, NODE_W * scale);
  const nh = Math.max(2, NODE_H * scale);
  for (const n of NODES) {
    const p = positions.get(n.id);
    if (!p) continue;
    const nx = ox + p.x * scale;
    const ny = oy + p.y * scale;

    let dim = false;
    if (cone) dim = !cone.has(n.id);
    else if (q) dim = !lastVisualMatches.has(n.id);
    else if (state.activeSection) dim = n.section !== state.activeSection && n.id !== state.selectedId;

    const isSelected = n.id === state.selectedId;
    const isMatch = q && lastVisualMatches.has(n.id);
    const isMain = MAIN_IDS.includes(n.id);
    const sec = getSectionMeta(n.section);

    ctx.globalAlpha = dim ? 0.18 : 0.92;
    ctx.fillStyle = isSelected ? "#1d4ed8" : isMatch ? "#d97706" : isMain ? "#be123c" : sec.color;
    ctx.fillRect(nx, ny, nw, nh);
    if (isSelected) {
      ctx.globalAlpha = 1;
      ctx.strokeStyle = "#1d4ed8";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(nx - 1.5, ny - 1.5, nw + 3, nh + 3);
    }
  }
  ctx.globalAlpha = 1;

  // Viewport rectangle
  const rect = canvasPane.getBoundingClientRect();
  const visH = isMobileLayout() ? Math.max(120, rect.height - getCoveredBottomHeight()) : rect.height;
  const { x, y, k } = state.transform;
  const vx = ox + (-x / k) * scale;
  const vy = oy + (-y / k) * scale;
  const vw = (rect.width / k) * scale;
  const vh = (visH / k) * scale;
  ctx.fillStyle = "rgba(37, 99, 235, 0.11)";
  ctx.strokeStyle = "rgba(37, 99, 235, 0.78)";
  ctx.lineWidth = 1.25;
  ctx.fillRect(vx, vy, vw, vh);
  ctx.strokeRect(vx, vy, vw, vh);
}

(function initMinimapInteraction() {
  const canvas = document.getElementById("minimap-canvas");
  let draggingMap = false;

  function panToClientPoint(clientX, clientY) {
    if (!minimapMap || !NODES.length) return;
    const mr = canvas.getBoundingClientRect();
    const gx = (clientX - mr.left - minimapMap.ox) / minimapMap.scale;
    const gy = (clientY - mr.top - minimapMap.oy) / minimapMap.scale;
    const cr = canvasPane.getBoundingClientRect();
    const visH = isMobileLayout() ? Math.max(120, cr.height - getCoveredBottomHeight()) : cr.height;
    const k = state.transform.k;
    state.transform.x = cr.width / 2 - gx * k;
    state.transform.y = visH / 2 - gy * k;
    applyTransform();
  }

  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    draggingMap = true;
    canvas.setPointerCapture(e.pointerId);
    panToClientPoint(e.clientX, e.clientY);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!draggingMap) return;
    panToClientPoint(e.clientX, e.clientY);
  });
  function stopMapDrag(e) {
    if (!draggingMap) return;
    draggingMap = false;
    try { canvas.releasePointerCapture(e.pointerId); } catch (_) {}
  }
  canvas.addEventListener("pointerup", stopMapDrag);
  canvas.addEventListener("pointercancel", stopMapDrag);
})();

function centerOnNode(id) {
  const p = positions.get(id);
  if (!p) return;
  const rect = canvasPane.getBoundingClientRect();
  const mobile = isMobileLayout();
  const coveredBottom = getCoveredBottomHeight();
  const visH = mobile ? Math.max(120, rect.height - coveredBottom) : rect.height;
  const k = Math.max(state.transform.k, mobile ? 0.72 : 0.85);
  state.transform.k = k;
  state.transform.x = rect.width / 2 - (p.x + NODE_W / 2) * k;
  state.transform.y = visH / 2 - (p.y + NODE_H / 2) * k;
  applyTransform();
}

let isDragging = false;
let dragStart = { x: 0, y: 0, tx: 0, ty: 0 };

canvasPane.addEventListener("mousedown", (e) => {
  if (e.button !== 0 || e.target.closest(".empty-overlay, .loading-overlay, .minimap")) return;
  isDragging = true;
  canvasPane.classList.add("dragging");
  dragStart = { x: e.clientX, y: e.clientY, tx: state.transform.x, ty: state.transform.y };
});
window.addEventListener("mousemove", (e) => {
  if (!isDragging) return;
  state.transform.x = dragStart.tx + (e.clientX - dragStart.x);
  state.transform.y = dragStart.ty + (e.clientY - dragStart.y);
  applyTransform();
});
window.addEventListener("mouseup", () => {
  isDragging = false;
  canvasPane.classList.remove("dragging");
});

// Touch pan & pinch-to-zoom on canvas
(function initCanvasTouch() {
  let mode = null; // "pan" | "pinch"
  let panStart = { x: 0, y: 0, tx: 0, ty: 0 };
  let pinchStart = { dist: 1, mx: 0, my: 0, tx: 0, ty: 0, k: 1 };
  let moved = false;

  function touchDist(t1, t2) {
    return Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
  }

  function touchMid(t1, t2, rect) {
    return {
      x: (t1.clientX + t2.clientX) / 2 - rect.left,
      y: (t1.clientY + t2.clientY) / 2 - rect.top,
    };
  }

  canvasPane.addEventListener("touchstart", (e) => {
    if (!NODES.length || e.target.closest(".empty-overlay, .loading-overlay, .canvas-hud, .cone-banner, .minimap")) return;
    if (e.touches.length === 1) {
      const t = e.touches[0];
      mode = "pan";
      moved = false;
      panStart = { x: t.clientX, y: t.clientY, tx: state.transform.x, ty: state.transform.y };
    } else if (e.touches.length === 2) {
      e.preventDefault();
      const rect = canvasPane.getBoundingClientRect();
      const mid = touchMid(e.touches[0], e.touches[1], rect);
      mode = "pinch";
      moved = true;
      canvasPane.classList.add("dragging");
      pinchStart = {
        dist: Math.max(1, touchDist(e.touches[0], e.touches[1])),
        mx: mid.x,
        my: mid.y,
        tx: state.transform.x,
        ty: state.transform.y,
        k: state.transform.k,
      };
    }
  }, { passive: false });

  canvasPane.addEventListener("touchmove", (e) => {
    if (!mode || !NODES.length) return;
    if (mode === "pan" && e.touches.length === 1) {
      const t = e.touches[0];
      const dx = t.clientX - panStart.x;
      const dy = t.clientY - panStart.y;
      if (!moved && Math.hypot(dx, dy) > 6) {
        moved = true;
        canvasPane.classList.add("dragging");
      }
      if (moved) {
        e.preventDefault();
        state.transform.x = panStart.tx + dx;
        state.transform.y = panStart.ty + dy;
        applyTransform();
      }
    } else if (e.touches.length === 2) {
      e.preventDefault();
      const rect = canvasPane.getBoundingClientRect();
      const mid = touchMid(e.touches[0], e.touches[1], rect);
      const dist = Math.max(1, touchDist(e.touches[0], e.touches[1]));
      if (mode !== "pinch") {
        mode = "pinch";
        moved = true;
        canvasPane.classList.add("dragging");
        pinchStart = {
          dist,
          mx: mid.x,
          my: mid.y,
          tx: state.transform.x,
          ty: state.transform.y,
          k: state.transform.k,
        };
        return;
      }
      const newK = Math.min(2.4, Math.max(getMinZoom(), pinchStart.k * (dist / pinchStart.dist)));
      const ratio = newK / pinchStart.k;
      state.transform.k = newK;
      state.transform.x = mid.x - (pinchStart.mx - pinchStart.tx) * ratio;
      state.transform.y = mid.y - (pinchStart.my - pinchStart.ty) * ratio;
      applyTransform();
    }
  }, { passive: false });

  function onTouchEnd(e) {
    if (!mode) return;
    if (moved) suppressCanvasClickUntil = Date.now() + 300;
    if (e.touches.length === 1) {
      const t = e.touches[0];
      mode = "pan";
      panStart = { x: t.clientX, y: t.clientY, tx: state.transform.x, ty: state.transform.y };
    } else if (e.touches.length === 0) {
      mode = null;
      canvasPane.classList.remove("dragging");
    }
  }

  canvasPane.addEventListener("touchend", onTouchEnd);
  canvasPane.addEventListener("touchcancel", onTouchEnd);
})();

// On mobile, tapping empty canvas dismisses open controls drawer or collapses sheet to peek
canvasPane.addEventListener("click", (e) => {
  if (!isMobileLayout() || Date.now() < suppressCanvasClickUntil) return;
  if (e.target.closest(".node-g, .canvas-hud, .empty-overlay, .loading-overlay, .cone-banner, .minimap")) return;
  if (topbarEl.classList.contains("controls-open")) {
    setMobileControlsOpen(false);
    return;
  }
  if (sheetState === "half" || sheetState === "full" || sheetState === "fullscreen") {
    setSheetState("peek");
  }
});

canvasPane.addEventListener("wheel", (e) => {
  if (!NODES.length) return;
  e.preventDefault();
  const rect = canvasPane.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  const my = e.clientY - rect.top;
  const factor = Math.exp(-e.deltaY * 0.0014);
  const newK = Math.min(2.4, Math.max(getMinZoom(), state.transform.k * factor));
  const ratio = newK / state.transform.k;
  state.transform.x = mx - (mx - state.transform.x) * ratio;
  state.transform.y = my - (my - state.transform.y) * ratio;
  state.transform.k = newK;
  applyTransform();
}, { passive: false });

function zoomBy(factor) {
  if (!NODES.length) return;
  const rect = canvasPane.getBoundingClientRect();
  const cx = rect.width / 2;
  const visH = isMobileLayout() ? Math.max(120, rect.height - getCoveredBottomHeight()) : rect.height;
  const cy = visH / 2;
  const newK = Math.min(2.4, Math.max(getMinZoom(), state.transform.k * factor));
  const ratio = newK / state.transform.k;
  state.transform.x = cx - (cx - state.transform.x) * ratio;
  state.transform.y = cy - (cy - state.transform.y) * ratio;
  state.transform.k = newK;
  applyTransform();
}

/* ================= UI CONTROLS & FILE LOADING ================= */

function buildSectionChips() {
  const bar = document.getElementById("filterbar");
  bar.querySelectorAll(".chip").forEach(c => c.remove());
  const spacer = bar.querySelector(".filter-spacer");

  const allChip = document.createElement("button");
  allChip.className = "chip active";
  allChip.dataset.sec = "";
  allChip.innerHTML = `All (${NODES.length})`;
  allChip.onclick = () => setSectionFilter(null);
  allChip.ondblclick = () => fitView();
  bar.insertBefore(allChip, spacer);

  for (const sec of SECTIONS_LIST) {
    const secIds = NODES.filter(n => n.section === sec.id).map(n => n.id);
    const chip = document.createElement("button");
    chip.className = "chip";
    chip.dataset.sec = sec.id;
    chip.title = "Click to filter · Double-click to fit section";
    chip.style.setProperty("--chip-color", sec.color);
    chip.innerHTML = `<span class="chip-dot"></span>${escapeHtml(sec.label)} (${secIds.length})`;
    chip.onclick = () => setSectionFilter(state.activeSection === sec.id ? null : sec.id);
    chip.ondblclick = () => {
      if (state.activeSection !== sec.id) setSectionFilter(sec.id, false);
      fitNodes(secIds);
    };
    bar.insertBefore(chip, spacer);
  }
}

function setSectionFilter(secKey, autoPan = true) {
  state.activeSection = secKey;
  document.querySelectorAll("#filterbar .chip").forEach(c => {
    const k = c.dataset.sec || null;
    c.classList.toggle("active", k === state.activeSection);
  });
  updateGraphVisuals();
  if (autoPan && secKey) {
    const secIds = NODES.filter(n => n.section === secKey).map(n => n.id);
    if (secIds.length && !isAnyNodeInViewport(secIds)) fitNodes(secIds);
  }
}

let topoFilteredIds = [];
let topoRenderedCount = 0;
let topoObserver = null;
const TOPO_CHUNK_SIZE = 30;

function renderNextTopoChunk() {
  const body = document.getElementById("topo-list-body");
  const oldSentinel = body.querySelector(".topo-load-more");
  if (oldSentinel) {
    if (topoObserver) topoObserver.unobserve(oldSentinel);
    oldSentinel.remove();
  }
  if (topoRenderedCount >= topoFilteredIds.length) return;

  const end = Math.min(topoFilteredIds.length, topoRenderedCount + TOPO_CHUNK_SIZE);
  const frag = document.createDocumentFragment();
  const wrapper = document.createElement("div");

  for (let i = topoRenderedCount; i < end; i++) {
    const { id, orderIdx } = topoFilteredIds[i];
    const n = nodeMap.get(id);
    const ks = getKindStyle(n.kind);
    const sec = getSectionMeta(n.section);
    const item = document.createElement("div");
    item.className = `topo-item${id === state.selectedId ? " is-current" : ""}`;
    item.dataset.jump = id;
    item.innerHTML = `
      <div class="topo-item-head">
        <span style="font-size:11px;color:var(--ink-subtle);font-weight:700;min-width:24px">#${orderIdx + 1}</span>
        <span class="ins-id">${escapeHtml(n.id)}</span>
        <span class="badge" style="background:${ks.bg};color:${ks.fg}">${escapeHtml(ks.full)}</span>
        <strong style="font-size:13px">${n.title}</strong>
        <span class="badge" style="margin-left:auto;background:${sec.color}18;color:${sec.color}">${escapeHtml(sec.label)}</span>
      </div>
      <div class="topo-item-stmt markdown-body">${renderMarkdown(n.statement)}</div>
    `;
    wrapper.appendChild(item);
  }

  renderMathIn(wrapper);
  bindNodeJumps(wrapper, () => {});
  while (wrapper.firstChild) frag.appendChild(wrapper.firstChild);
  body.appendChild(frag);
  topoRenderedCount = end;

  if (topoRenderedCount < topoFilteredIds.length) {
    const moreBtn = document.createElement("button");
    moreBtn.type = "button";
    moreBtn.className = "btn topo-load-more";
    moreBtn.textContent = `Load more (${topoFilteredIds.length - topoRenderedCount} remaining)`;
    moreBtn.onclick = renderNextTopoChunk;
    body.appendChild(moreBtn);
    if (topoObserver) topoObserver.observe(moreBtn);
  }
}

function refreshTopoList() {
  const body = document.getElementById("topo-list-body");
  const q = document.getElementById("topo-search").value.trim().toLowerCase();
  const field = document.getElementById("topo-search-field").value;
  const secVal = document.getElementById("topo-sec-filter").value;
  const kindVal = document.getElementById("topo-kind-filter").value;

  topoFilteredIds = [];
  for (let i = 0; i < TOPO_ORDER.length; i++) {
    const id = TOPO_ORDER[i];
    const n = nodeMap.get(id);
    if (secVal && n.section !== secVal) continue;
    if (kindVal && n.kind !== kindVal) continue;
    if (q && !nodeMatchesSearch(id, q, field)) continue;
    topoFilteredIds.push({ id, orderIdx: i });
  }

  const info = document.getElementById("topo-match-info");
  info.textContent = topoFilteredIds.length === TOPO_ORDER.length
    ? `${TOPO_ORDER.length} total`
    : `${topoFilteredIds.length} of ${TOPO_ORDER.length}`;

  if (topoObserver) topoObserver.disconnect();
  body.innerHTML = "";
  body.scrollTop = 0;
  topoRenderedCount = 0;

  if (topoFilteredIds.length === 0) {
    body.innerHTML = `<div class="empty-note" style="padding:16px 4px">No matching statements.</div>`;
    return;
  }

  topoObserver = new IntersectionObserver((entries) => {
    if (entries.some(e => e.isIntersecting)) renderNextTopoChunk();
  }, { root: body, rootMargin: "240px" });

  renderNextTopoChunk();
}

function openTopoModal() {
  if (!NODES.length) return;
  const modal = document.getElementById("list-modal");
  document.getElementById("topo-count").textContent = TOPO_ORDER.length;

  const secSel = document.getElementById("topo-sec-filter");
  secSel.innerHTML = `<option value="">All sections</option>` + SECTIONS_LIST
    .map(s => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.label)}</option>`)
    .join("");
  if (state.activeSection) secSel.value = state.activeSection;

  const presentKinds = [...new Set(NODES.map(n => n.kind))];
  const kindSel = document.getElementById("topo-kind-filter");
  kindSel.innerHTML = `<option value="">All kinds</option>` + presentKinds
    .map(k => `<option value="${escapeHtml(k)}">${escapeHtml(getKindStyle(k).full)}</option>`)
    .join("");

  const topoField = document.getElementById("topo-search-field");
  const topoInput = document.getElementById("topo-search");
  topoField.value = state.searchField;
  topoInput.value = state.searchQuery;
  updateSearchPlaceholder(topoInput, topoField.value, "Filter");
  modal.classList.add("open");
  syncSearchFieldWidth(topoField);
  refreshTopoList();
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

function setLoadingOverlay(visible, label = "Loading…") {
  const overlay = document.getElementById("loading-overlay");
  if (visible) document.getElementById("loading-text").textContent = label;
  overlay.classList.toggle("visible", visible);
}

function nextPaint() {
  return new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

let latestOpen = 0;
const viewerReady = new Promise(resolve => {
  document.addEventListener("DOMContentLoaded", resolve, { once: true });
});

async function loadUrl(url, label = url) {
  const request = ++latestOpen;
  const error = document.getElementById("file-error");
  error.hidden = true;
  setLoadingOverlay(true, `Loading ${label}…`);
  try {
    await nextPaint();
    if (request !== latestOpen) return;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const parsed = await response.json();
    await viewerReady;
    if (request !== latestOpen) return;
    if (Array.isArray(parsed?.nodes) && parsed.nodes.length >= 40) {
      setLoadingOverlay(true, `Rendering ${parsed.nodes.length} statements…`);
      await nextPaint();
      if (request !== latestOpen) return;
    }
    loadDatabase(parsed, label);
  } catch (err) {
    if (request !== latestOpen) return;
    error.textContent = `Could not load "${label}". ${err.message}`;
    error.hidden = false;
  } finally {
    if (request === latestOpen) setLoadingOverlay(false);
  }
}

async function loadFileObject(file) {
  const request = ++latestOpen;
  const error = document.getElementById("file-error");
  error.hidden = true;
  setLoadingOverlay(true, `Loading ${file.name}…`);
  try {
    await nextPaint();
    if (request !== latestOpen) return;
    const source = await file.text();
    await viewerReady;
    if (request !== latestOpen) return;
    const parsed = JSON.parse(source);
    if (Array.isArray(parsed?.nodes) && parsed.nodes.length >= 40) {
      setLoadingOverlay(true, `Rendering ${parsed.nodes.length} statements…`);
      await nextPaint();
      if (request !== latestOpen) return;
    }
    loadDatabase(parsed, file.name);
  } catch (err) {
    if (request !== latestOpen) return;
    error.textContent = `Could not open "${file.name}". ${err.message}`;
    error.hidden = false;
  } finally {
    if (request === latestOpen) setLoadingOverlay(false);
  }
}

// Event wiring
const trToggle = document.getElementById("tr-toggle");
const trCheckbox = document.getElementById("tr-checkbox");
trCheckbox.addEventListener("change", () => {
  state.transitiveReduction = trCheckbox.checked;
  trToggle.classList.toggle("active", state.transitiveReduction);
  updateMobileControlsBadge();
  updateStats();
  if (state.selectedId) renderInspector(state.selectedId);
  updateGraphVisuals();
});

const orientBtn = document.getElementById("btn-orient");
const orientFromEl = document.getElementById("orient-from");
const orientToEl = document.getElementById("orient-to");
orientBtn.addEventListener("click", async () => {
  orientation = orientation === "TB" ? "LR" : "TB";
  orientFromEl.textContent = orientation === "TB" ? "Top" : "Left";
  orientToEl.textContent = orientation === "TB" ? "Bottom" : "Right";
  orientBtn.setAttribute("aria-label", orientation === "TB" ? "Layout: Top to Bottom" : "Layout: Left to Right");
  if (!NODES.length) return;
  const showLoader = NODES.length >= 40;
  if (showLoader) {
    setLoadingOverlay(true, "Updating layout…");
    await nextPaint();
  }
  try {
    computeLayout();
    buildGraphDOM();
    fitView();
  } finally {
    if (showLoader) setLoadingOverlay(false);
  }
});

function handleFitView() {
  if (isMobileLayout()) {
    setMobileControlsOpen(false);
    if (sheetState === "full" || sheetState === "fullscreen") setSheetState("peek");
  }
  fitView();
}

document.getElementById("btn-fit").addEventListener("click", handleFitView);
document.getElementById("hud-fit").addEventListener("click", handleFitView);
document.getElementById("btn-main").addEventListener("click", () => {
  if (!MAIN_IDS.length) return;
  if (isMobileLayout()) setMobileControlsOpen(false);
  const nextIndex = (MAIN_IDS.indexOf(state.selectedId) + 1) % MAIN_IDS.length;
  selectNode(MAIN_IDS[nextIndex], true);
});
document.getElementById("btn-list").addEventListener("click", () => {
  if (isMobileLayout()) setMobileControlsOpen(false);
  openTopoModal();
});
mobileControlsBtn.addEventListener("click", () => {
  setMobileControlsOpen(!topbarEl.classList.contains("controls-open"));
});
document.getElementById("modal-close").addEventListener("click", () => {
  document.getElementById("list-modal").classList.remove("open");
});
document.getElementById("list-modal").addEventListener("click", (e) => {
  if (e.target.id === "list-modal") e.target.classList.remove("open");
});
document.getElementById("topo-list-body").addEventListener("click", (e) => {
  if (e.target.closest("a, .topo-load-more")) return;
  const target = e.target.closest("[data-jump]");
  if (!target) return;
  document.getElementById("list-modal").classList.remove("open");
  selectNode(target.dataset.jump, true);
});
const topoSearchInput = document.getElementById("topo-search");
const topoSearchField = document.getElementById("topo-search-field");
topoSearchInput.addEventListener("input", refreshTopoList);
topoSearchField.addEventListener("change", () => {
  syncSearchFieldWidth(topoSearchField);
  updateSearchPlaceholder(topoSearchInput, topoSearchField.value, "Filter");
  refreshTopoList();
  topoSearchInput.focus();
});
document.getElementById("topo-sec-filter").addEventListener("change", refreshTopoList);
document.getElementById("topo-kind-filter").addEventListener("change", refreshTopoList);
document.getElementById("cone-fit").addEventListener("click", () => {
  const cone = getConeNodes();
  if (cone && cone.size) {
    if (isMobileLayout() && (sheetState === "full" || sheetState === "fullscreen")) setSheetState("peek");
    fitNodes(cone);
  }
});
document.getElementById("cone-clear").addEventListener("click", () => {
  state.coneMode = null;
  if (state.selectedId) renderInspector(state.selectedId);
  updateGraphVisuals();
});
document.getElementById("btn-minimap").addEventListener("click", () => {
  setMinimapVisible(!minimapVisible);
});

const fileInput = document.getElementById("file-input");
document.getElementById("btn-load").addEventListener("click", () => fileInput.click());
document.getElementById("empty-load-btn").addEventListener("click", () => fileInput.click());
document.getElementById("empty-demo-btn").addEventListener("click", () => loadUrl("./demo.json", "demo.json"));
if (new URLSearchParams(window.location.search).has("demo")) {
  loadUrl("./demo.json", "demo.json");
}
fileInput.addEventListener("change", () => {
  if (fileInput.files && fileInput.files[0]) {
    loadFileObject(fileInput.files[0]);
    fileInput.value = "";
  }
});

// Drag & drop JSON anywhere
let dragDepth = 0;
const dropOverlay = document.getElementById("drop-overlay");
window.addEventListener("dragenter", (e) => {
  if (e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files")) {
    e.preventDefault();
    dragDepth++;
    dropOverlay.classList.add("visible");
  }
});
window.addEventListener("dragover", (e) => {
  if (e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files")) {
    e.preventDefault();
  }
});
window.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dropOverlay.classList.remove("visible");
});
window.addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0;
  dropOverlay.classList.remove("visible");
  const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) loadFileObject(file);
});

document.getElementById("zoom-in").addEventListener("click", () => zoomBy(1.22));
document.getElementById("zoom-out").addEventListener("click", () => zoomBy(1 / 1.22));

const searchInput = document.getElementById("search-input");
const searchField = document.getElementById("search-field");
const searchClear = document.getElementById("search-clear");
syncSearchFieldWidth(searchField);
searchField.addEventListener("change", () => {
  state.searchField = searchField.value;
  syncSearchFieldWidth(searchField);
  updateSearchPlaceholder(searchInput, state.searchField, "Search");
  searchMatchIndex = -1;
  updateGraphVisuals();
  searchInput.focus();
});
searchInput.addEventListener("input", () => {
  state.searchQuery = searchInput.value;
  searchMatchIndex = -1;
  searchClear.classList.toggle("visible", state.searchQuery.length > 0);
  updateMobileControlsBadge();
  updateGraphVisuals();
});
searchInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    if (isMobileLayout()) {
      searchInput.blur();
      setMobileControlsOpen(false);
    }
    jumpSearchMatch(e.shiftKey ? -1 : 1);
  } else if (e.key === "Escape") {
    if (state.searchQuery) {
      searchClear.click();
    } else {
      searchInput.blur();
    }
  }
});
document.getElementById("search-prev").addEventListener("click", () => jumpSearchMatch(-1));
document.getElementById("search-next").addEventListener("click", () => jumpSearchMatch(1));
searchClear.addEventListener("click", () => {
  searchInput.value = "";
  state.searchQuery = "";
  searchMatchIndex = -1;
  searchClear.classList.remove("visible");
  updateMobileControlsBadge();
  updateGraphVisuals();
});

// Keyboard shortcuts for navigating large DAGs
window.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    if (isMobileLayout()) setMobileControlsOpen(true);
    searchInput.focus();
    searchInput.select();
    return;
  }
  const tag = document.activeElement?.tagName;
  const inField = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
  if (e.key === "Escape") {
    const modal = document.getElementById("list-modal");
    if (modal.classList.contains("open")) {
      modal.classList.remove("open");
    } else if (state.coneMode) {
      state.coneMode = null;
      if (state.selectedId) renderInspector(state.selectedId);
      updateGraphVisuals();
    } else if (state.searchQuery) {
      searchClear.click();
    } else if (state.activeSection) {
      setSectionFilter(null);
    }
    return;
  }
  if (inField || e.metaKey || e.ctrlKey) return;
  if (e.altKey && e.key === "ArrowLeft") {
    e.preventDefault();
    navigateHistory(-1);
  } else if (e.altKey && e.key === "ArrowRight") {
    e.preventDefault();
    navigateHistory(1);
  } else if (e.altKey) {
    return;
  } else if (e.key === "/") {
    e.preventDefault();
    if (isMobileLayout()) setMobileControlsOpen(true);
    searchInput.focus();
    searchInput.select();
  } else if (e.key === "f" || e.key === "0") {
    handleFitView();
  } else if (e.key === "+" || e.key === "=") {
    zoomBy(1.22);
  } else if (e.key === "-") {
    zoomBy(1 / 1.22);
  } else if (e.key === "m") {
    setMinimapVisible(!minimapVisible);
  } else if (e.key === "[") {
    navigateHistory(-1);
  } else if (e.key === "]") {
    navigateHistory(1);
  }
});

// Mobile bottom sheet drag & toggle controls
(function initMobileSheet() {
  const sheetBar = document.getElementById("sheet-bar");
  const inspectorHead = document.getElementById("inspector-head");
  const expandBtn = document.getElementById("sheet-expand");
  const collapseBtn = document.getElementById("sheet-collapse");

  expandBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const idx = SHEET_STOPS.indexOf(sheetState);
    if (idx >= 0 && idx < SHEET_STOPS.length - 1) setSheetState(SHEET_STOPS[idx + 1]);
  });

  collapseBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const idx = SHEET_STOPS.indexOf(sheetState);
    if (idx > 0) setSheetState(SHEET_STOPS[idx - 1]);
  });

  let dragging = false;
  let startY = 0;
  let startH = 0;
  let lastY = 0;
  let lastTime = 0;
  let velocityY = 0;
  let didDrag = false;

  function onPointerDown(e) {
    if (!isMobileLayout() || sheetState === "hidden") return;
    if (e.target.closest("button, a, input")) return;
    dragging = true;
    didDrag = false;
    startY = e.clientY;
    lastY = e.clientY;
    lastTime = performance.now();
    velocityY = 0;
    startH = inspectorEl.getBoundingClientRect().height;
    inspectorEl.classList.add("sheet-dragging");
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e) {
    if (!dragging) return;
    const dy = startY - e.clientY;
    if (!didDrag && Math.abs(dy) > 5) didDrag = true;
    if (!didDrag) return;
    const now = performance.now();
    const dt = Math.max(1, now - lastTime);
    velocityY = (e.clientY - lastY) / dt; // positive = dragging down
    lastY = e.clientY;
    lastTime = now;
    const { peekH, fullscreenH } = getSheetHeights();
    const nextH = Math.min(fullscreenH, Math.max(peekH, startH + dy));
    inspectorEl.style.height = `${nextH}px`;
  }

  function onPointerUp(e) {
    if (!dragging) return;
    dragging = false;
    inspectorEl.classList.remove("sheet-dragging");
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch (_) {}

    if (!didDrag) {
      inspectorEl.style.height = "";
      if (sheetState === "peek") setSheetState("half");
      return;
    }

    const curH = inspectorEl.getBoundingClientRect().height;
    const { peekH, halfH, fullH, fullscreenH } = getSheetHeights();
    const stopHeights = [peekH, halfH, fullH, fullscreenH];
    let nearestIdx = 0;
    for (let i = 1; i < stopHeights.length; i++) {
      if (Math.abs(curH - stopHeights[i]) < Math.abs(curH - stopHeights[nearestIdx])) {
        nearestIdx = i;
      }
    }
    const startIdx = Math.max(0, SHEET_STOPS.indexOf(sheetState));
    let targetIdx = nearestIdx;
    if (velocityY < -0.45) {
      targetIdx = Math.min(SHEET_STOPS.length - 1, Math.max(nearestIdx, startIdx + 1));
    } else if (velocityY > 0.45) {
      targetIdx = Math.max(0, Math.min(nearestIdx, startIdx - 1));
    }
    setSheetState(SHEET_STOPS[targetIdx]);
  }

  for (const el of [sheetBar, inspectorHead]) {
    el.addEventListener("pointerdown", onPointerDown);
    el.addEventListener("pointermove", onPointerMove);
    el.addEventListener("pointerup", onPointerUp);
    el.addEventListener("pointercancel", onPointerUp);
  }
})();

// Resizable detail panel (desktop) + layout mode synchronization
(function initPanelResizer() {
  const inspector = document.getElementById("inspector");
  const resizer = document.getElementById("panel-resizer");
  const STORAGE_KEY = "dag-inspector-width";
  const DEFAULT_W = 440;
  const MIN_W = 260;
  const MIN_CANVAS_W = 240;

  function clampWidth(w) {
    const maxW = Math.max(MIN_W, window.innerWidth - MIN_CANVAS_W);
    return Math.min(maxW, Math.max(MIN_W, Math.round(w)));
  }

  function applyWidth(w, persist = false) {
    if (isMobileLayout()) return;
    const clamped = clampWidth(w);
    inspector.style.width = `${clamped}px`;
    if (persist) {
      try { localStorage.setItem(STORAGE_KEY, String(clamped)); } catch (_) {}
    }
    scheduleMinimapRender();
  }

  function restoreDesktopWidth() {
    let target = DEFAULT_W;
    try {
      const saved = Number(localStorage.getItem(STORAGE_KEY));
      if (Number.isFinite(saved) && saved >= MIN_W) target = saved;
    } catch (_) {}
    applyWidth(target, false);
  }

  if (!isMobileLayout()) {
    restoreDesktopWidth();
  }

  let resizing = false;
  let startX = 0;
  let startW = DEFAULT_W;

  resizer.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || isMobileLayout()) return;
    e.preventDefault();
    resizing = true;
    startX = e.clientX;
    startW = inspector.getBoundingClientRect().width;
    resizer.classList.add("dragging");
    document.body.classList.add("resizing");
    resizer.setPointerCapture(e.pointerId);
  });

  resizer.addEventListener("pointermove", (e) => {
    if (!resizing) return;
    applyWidth(startW + (startX - e.clientX), false);
  });

  function stopResize(e) {
    if (!resizing) return;
    resizing = false;
    resizer.classList.remove("dragging");
    document.body.classList.remove("resizing");
    try { resizer.releasePointerCapture(e.pointerId); } catch (_) {}
    applyWidth(inspector.getBoundingClientRect().width, true);
  }

  resizer.addEventListener("pointerup", stopResize);
  resizer.addEventListener("pointercancel", stopResize);
  resizer.addEventListener("dblclick", () => applyWidth(DEFAULT_W, true));

  mobileMql.addEventListener("change", (e) => {
    if (e.matches) {
      inspector.style.width = "";
      setSheetState(NODES.length ? (sheetState === "hidden" ? "peek" : sheetState) : "hidden");
    } else {
      inspector.style.height = "";
      setMobileControlsOpen(false);
      restoreDesktopWidth();
    }
    syncSearchFieldWidth(document.getElementById("search-field"));
    syncSearchFieldWidth(document.getElementById("topo-search-field"));
  });

  window.addEventListener("resize", () => {
    if (isMobileLayout()) return;
    const cur = inspector.getBoundingClientRect().width;
    if (cur) applyWidth(cur, false);
  });
})();

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    const bundle = new URL(import.meta.url).pathname.split("/").pop();
    navigator.serviceWorker.register(`./sw.js?build=${encodeURIComponent(bundle)}`).catch(() => {});
  });
}
