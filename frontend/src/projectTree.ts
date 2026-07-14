import type { DocumentSummary } from "../electron/contracts";

export type ProjectTreeStatus = "queued" | "review" | "error" | "stale" | "confirmed" | "skipped" | "missing" | string;
export type ProjectTreeCounts = { total: number; pending: number; errors: number; stale: number; completed: number };
export type ProjectTreeNode =
  | { kind: "folder"; id: string; name: string; relativePath: string; depth: number; counts: ProjectTreeCounts; children: ProjectTreeNode[] }
  | { kind: "file"; id: string; name: string; relativePath: string; depth: number; status: ProjectTreeStatus; document: DocumentSummary };
export type TreeQuery = { search: string; statuses: ReadonlySet<string>; sort: "natural" | "status"; expanded: ReadonlySet<string> };
export type TreePatch = { type: "upsert"; document: DocumentSummary } | { type: "remove"; documentId: string };
export type ReviewSequence = { documentIds: string[]; currentIndex: number; current: DocumentSummary | null; previous: DocumentSummary | null; next: DocumentSummary | null };

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const EMPTY_COUNTS = (): ProjectTreeCounts => ({ total: 0, pending: 0, errors: 0, stale: 0, completed: 0 });
const completed = new Set(["confirmed", "corrected", "skipped"]);
const pending = new Set(["queued", "review", "processing", "imported"]);
const statusRank = (status: string) => status === "error" || status === "missing" ? 0 : status === "stale" ? 1 : pending.has(status) ? 2 : completed.has(status) ? 4 : 3;

function addCount(counts: ProjectTreeCounts, status: string): void {
  counts.total += 1;
  if (status === "error" || status === "missing") counts.errors += 1;
  else if (status === "stale") counts.stale += 1;
  else if (completed.has(status)) counts.completed += 1;
  else counts.pending += 1;
}

export function buildProjectTree(documents: readonly DocumentSummary[]): ProjectTreeNode[] {
  type MutableFolder = Extract<ProjectTreeNode, { kind: "folder" }>;
  const root: MutableFolder = { kind: "folder", id: "folder:", name: "", relativePath: "", depth: -1, counts: EMPTY_COUNTS(), children: [] };
  const folders = new Map<string, MutableFolder>([["", root]]);
  for (const document of documents) {
    const parts = document.relativePath.replaceAll("\\", "/").split("/").filter(Boolean);
    let parent = root; let path = "";
    for (let index = 0; index < parts.length - 1; index += 1) {
      path = path ? `${path}/${parts[index]}` : parts[index];
      let folder = folders.get(path);
      if (!folder) {
        folder = { kind: "folder", id: `folder:${path}`, name: parts[index], relativePath: path, depth: index, counts: EMPTY_COUNTS(), children: [] };
        folders.set(path, folder); parent.children.push(folder);
      }
      addCount(folder.counts, document.status); parent = folder;
    }
    parent.children.push({ kind: "file", id: document.id, name: parts.at(-1) ?? document.originalName, relativePath: document.relativePath, depth: Math.max(0, parts.length - 1), status: document.status, document });
    addCount(root.counts, document.status);
  }
  return root.children;
}

const matches = (node: ProjectTreeNode, query: TreeQuery): boolean => {
  const needle = query.search.trim().toLocaleLowerCase();
  if (node.kind === "file") return (!needle || node.relativePath.toLocaleLowerCase().includes(needle)) && (!query.statuses.size || query.statuses.has(node.status));
  return !needle || node.relativePath.toLocaleLowerCase().includes(needle);
};

export function flattenProjectTree(nodes: readonly ProjectTreeNode[], query: TreeQuery): ProjectTreeNode[] {
  const result: ProjectTreeNode[] = [];
  const visit = (items: readonly ProjectTreeNode[]): boolean => {
    let any = false;
    const ordered = [...items].sort((left, right) => {
      if (left.kind !== right.kind) return left.kind === "folder" ? -1 : 1;
      if (query.sort === "status" && left.kind === "file" && right.kind === "file") {
        const rank = statusRank(left.status) - statusRank(right.status); if (rank) return rank;
      }
      return collator.compare(left.name, right.name);
    });
    for (const node of ordered) {
      if (node.kind === "file") { if (matches(node, query)) { result.push(node); any = true; } continue; }
      const insertion = result.length; result.push(node);
      const expanded = query.expanded.has(node.relativePath) || Boolean(query.search.trim()) || query.statuses.size > 0;
      const childMatch = expanded ? visit(node.children) : node.children.some((child) => child.kind === "file" ? matches(child, query) : true);
      if (!matches(node, query) && !childMatch) result.splice(insertion, 1); else any = true;
    }
    return any;
  };
  visit(nodes); return result;
}

export function selectReviewSequence(rows: readonly ProjectTreeNode[], currentId: string | null): ReviewSequence {
  const documents = rows.flatMap((node) => node.kind === "file" ? [node.document] : []);
  const currentIndex = currentId ? documents.findIndex((document) => document.id === currentId) : (documents.length ? 0 : -1);
  return { documentIds: documents.map(({ id }) => id), currentIndex, current: documents[currentIndex] ?? null, previous: documents[currentIndex - 1] ?? null, next: documents[currentIndex + 1] ?? null };
}

export function applyTreePatch(documents: readonly DocumentSummary[], patch: TreePatch): DocumentSummary[] {
  if (patch.type === "remove") return documents.filter(({ id }) => id !== patch.documentId);
  const index = documents.findIndex(({ id }) => id === patch.document.id);
  if (index < 0) return [...documents, patch.document];
  const next = [...documents]; next[index] = patch.document; return next;
}
export function applyTreePatches(documents:readonly DocumentSummary[],patches:readonly TreePatch[]):DocumentSummary[]{return patches.reduce<DocumentSummary[]>((current,patch)=>applyTreePatch(current,patch),[...documents]);}

export function virtualWindow<T>(rows: readonly T[], scrollTop: number, viewportHeight: number, rowHeight = 44, overscan = 8): { rows: T[]; start: number; offset: number; totalHeight: number } {
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const end = Math.min(rows.length, Math.ceil((scrollTop + viewportHeight) / rowHeight) + overscan);
  return { rows: rows.slice(start, end), start, offset: start * rowHeight, totalHeight: rows.length * rowHeight };
}
