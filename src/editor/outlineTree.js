// Typora-style collapsible heading outline tree & collapse state manager.
// Pure, framework-free logic so it is easy to maintain and unit-test.

export function isDefaultCollapsed(node) {
  // H1 starts expanded so top-level chapters (H2) are visible;
  // H2+ headings with children start collapsed so H3/H4+ stay neatly folded by default.
  return Boolean(node && node.children.length > 0 && node.level >= 2);
}

export function buildOutlineTree(headings = []) {
  const roots = [];
  const nodes = [];
  const stack = [];
  const siblingCounts = new Map();

  for (let idx = 0; idx < headings.length; idx++) {
    const h = headings[idx];
    while (stack.length > 0 && stack[stack.length - 1].level >= h.level) {
      stack.pop();
    }
    const parent = stack.length > 0 ? stack[stack.length - 1] : null;
    const parentKey = parent ? parent.key : 'root';
    const sig = `${parentKey}|h${h.level}|${h.text}`;
    const occ = (siblingCounts.get(sig) || 0) + 1;
    siblingCounts.set(sig, occ);

    const node = {
      idx,
      level: h.level,
      text: h.text,
      pos: h.pos,
      sourcePos: h.sourcePos,
      parent,
      children: [],
      depth: parent ? parent.depth + 1 : 0,
      key: `${sig}#${occ}`
    };

    if (parent) parent.children.push(node);
    else roots.push(node);

    nodes.push(node);
    stack.push(node);
  }

  return { roots, nodes };
}

export function createOutlineCollapseState() {
  const overrides = new Map();

  const isCollapsed = (node) => {
    if (!node || node.children.length === 0) return false;
    if (overrides.has(node.key)) return overrides.get(node.key);
    return isDefaultCollapsed(node);
  };

  const setCollapsed = (node, collapsed) => {
    if (!node || node.children.length === 0) return;
    overrides.set(node.key, Boolean(collapsed));
  };

  const toggle = (node) => {
    if (!node || node.children.length === 0) return false;
    const next = !isCollapsed(node);
    overrides.set(node.key, next);
    return next;
  };

  const setBranch = (node, collapsed) => {
    if (!node) return;
    if (node.children.length > 0) overrides.set(node.key, Boolean(collapsed));
    for (const child of node.children) setBranch(child, collapsed);
  };

  const expandAll = (nodes) => {
    for (const node of nodes) {
      if (node.children.length > 0) overrides.set(node.key, false);
    }
  };

  const collapseAll = (nodes) => {
    for (const node of nodes) {
      if (node.children.length > 0) overrides.set(node.key, true);
    }
  };

  const resetDefault = () => {
    overrides.clear();
  };

  const revealNode = (node) => {
    let changed = false;
    let cur = node?.parent || null;
    while (cur) {
      if (isCollapsed(cur)) {
        overrides.set(cur.key, false);
        changed = true;
      }
      cur = cur.parent;
    }
    return changed;
  };

  const findVisibleActiveIdx = (nodes, activeIdx) => {
    let cur = nodes[activeIdx];
    if (!cur) return -1;
    let visible = cur;
    let p = cur.parent;
    while (p) {
      if (isCollapsed(p)) visible = p;
      p = p.parent;
    }
    return visible.idx;
  };

  const prune = (nodes) => {
    const liveKeys = new Set(nodes.map((n) => n.key));
    for (const k of overrides.keys()) {
      if (!liveKeys.has(k)) overrides.delete(k);
    }
  };

  return {
    isCollapsed,
    setCollapsed,
    toggle,
    setBranch,
    expandAll,
    collapseAll,
    resetDefault,
    revealNode,
    findVisibleActiveIdx,
    prune
  };
}
