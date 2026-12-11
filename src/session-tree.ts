import type { SessionInfo } from "@earendil-works/pi-coding-agent";
import { pathComparisonKey } from "./session-text.ts";

export interface SessionTreeRow {
  session: SessionInfo;
  treePrefix: string;
}

interface SessionTreeNode {
  session: SessionInfo;
  children: SessionTreeNode[];
  latestActivity: number;
}

function updateLatestActivity(node: SessionTreeNode): number {
  for (const child of node.children) {
    node.latestActivity = Math.max(node.latestActivity, updateLatestActivity(child));
  }
  return node.latestActivity;
}

function sortByLatestActivity(nodes: SessionTreeNode[]): void {
  nodes.sort((first, second) => second.latestActivity - first.latestActivity);
  for (const node of nodes) sortByLatestActivity(node.children);
}

export function buildSessionTreeRows(sessions: SessionInfo[], platform = process.platform): SessionTreeRow[] {
  const nodesByPath = new Map<string, SessionTreeNode>();
  for (const session of sessions) {
    nodesByPath.set(pathComparisonKey(session.path, platform), {
      session,
      children: [],
      latestActivity: session.modified.getTime(),
    });
  }
  const roots: SessionTreeNode[] = [];
  for (const node of nodesByPath.values()) {
    const parentPath = node.session.parentSessionPath;
    const parent = parentPath ? nodesByPath.get(pathComparisonKey(parentPath, platform)) : undefined;
    if (parent && parent !== node) parent.children.push(node);
    else roots.push(node);
  }
  for (const root of roots) updateLatestActivity(root);
  sortByLatestActivity(roots);

  const rows: SessionTreeRow[] = [];
  const visited = new Set<SessionTreeNode>();
  const walk = (node: SessionTreeNode, ancestorPrefix: string, branch: string, childPrefix: string) => {
    if (visited.has(node)) return;
    visited.add(node);
    rows.push({ session: node.session, treePrefix: ancestorPrefix + branch });
    node.children.forEach((child, index) => {
      const isLast = index === node.children.length - 1;
      walk(child, ancestorPrefix + childPrefix, isLast ? "└─ " : "├─ ", isLast ? "   " : "│  ");
    });
  };
  for (const root of roots) walk(root, "", "", "");
  for (const node of nodesByPath.values()) walk(node, "", "", "");
  return rows;
}
