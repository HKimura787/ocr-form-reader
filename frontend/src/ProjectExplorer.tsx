import { useEffect, useMemo, useRef, useState } from "react";
import type { DocumentSummary } from "../electron/contracts";
import { buildProjectTree, flattenProjectTree, selectReviewSequence, virtualWindow, type ProjectTreeNode } from "./projectTree";

type Props = { documents: DocumentSummary[]; selectedId: string | null; onSelect(document: DocumentSummary): void; onSkip?(): void };
const ROW_HEIGHT = 44;

export function ProjectExplorer({ documents, selectedId, onSelect, onSkip }: Props) {
  const [search, setSearch] = useState(""); const [status, setStatus] = useState("all"); const [sort, setSort] = useState<"natural" | "status">("natural");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set()); const [scrollTop, setScrollTop] = useState(0); const [height, setHeight] = useState(500);
  const viewport = useRef<HTMLDivElement>(null);
  const tree = useMemo(() => buildProjectTree(documents), [documents]);
  const rows = useMemo(() => flattenProjectTree(tree, { search, statuses: status === "all" ? new Set() : new Set([status]), sort, expanded }), [tree, search, status, sort, expanded]);
  const sequence = useMemo(() => selectReviewSequence(rows, selectedId), [rows, selectedId]);
  const windowed = virtualWindow(rows, scrollTop, height, ROW_HEIGHT);
  useEffect(() => { const node = viewport.current; if (!node) return; const observer = new ResizeObserver(([entry]) => setHeight(entry.contentRect.height)); observer.observe(node); return () => observer.disconnect(); }, []);
  useEffect(() => { const index = rows.findIndex((node) => node.kind === "file" && node.id === selectedId); const node = viewport.current; if (index < 0 || !node) return; const top = index * ROW_HEIGHT; if (top < node.scrollTop || top + ROW_HEIGHT > node.scrollTop + node.clientHeight) node.scrollTo({ top: Math.max(0, top - node.clientHeight / 2), behavior: "smooth" }); }, [rows, selectedId]);
  const completed = documents.filter((document) => ["confirmed", "corrected", "skipped"].includes(document.status)).length;
  const toggle = (path: string) => setExpanded((value) => { const next = new Set(value); next.has(path) ? next.delete(path) : next.add(path); return next; });
  return <aside className="projectExplorer" aria-label="プロジェクト エクスプローラー">
    <div className="explorerReviewNav"><b>{sequence.currentIndex < 0 ? 0 : sequence.currentIndex + 1} / {sequence.documentIds.length}</b><span>{documents.length ? Math.round(completed / documents.length * 100) : 0}%</span><button onClick={()=>sequence.previous&&onSelect(sequence.previous)} disabled={!sequence.previous}>前へ</button><button onClick={()=>sequence.next&&onSelect(sequence.next)} disabled={!sequence.next}>次へ</button><button onClick={onSkip} disabled={!sequence.current}>スキップ</button></div>
    <div className="explorerProgress" role="progressbar" aria-valuemin={0} aria-valuemax={documents.length} aria-valuenow={completed}><i style={{ width: `${documents.length ? completed / documents.length * 100 : 0}%` }} /></div>
    <div className="explorerControls"><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="ファイルを検索" aria-label="ファイルを検索"/><select value={status} onChange={(event) => setStatus(event.target.value)} aria-label="状態フィルター"><option value="all">すべて</option><option value="queued">未確認</option><option value="error">エラー</option><option value="stale">変更済み</option><option value="confirmed">完了</option></select><select value={sort} onChange={(event) => setSort(event.target.value as "natural" | "status")} aria-label="並び順"><option value="natural">自然順</option><option value="status">状態順</option></select></div>
    <div className="explorerViewport" ref={viewport} onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}><div style={{ height: windowed.totalHeight, position: "relative" }}><div style={{ position: "absolute", insetInline: 0, top: windowed.offset }}>{windowed.rows.map((node: ProjectTreeNode) => node.kind === "folder" ? <button type="button" className="explorerRow explorerFolder" key={node.id} style={{ paddingInlineStart: 10 + node.depth * 16 }} onClick={() => toggle(node.relativePath)}><span>{expanded.has(node.relativePath) || search || status !== "all" ? "▾" : "▸"}</span><strong title={node.relativePath}>{node.name}</strong><small>{node.counts.total}・未{node.counts.pending}・ERR {node.counts.errors}・変更 {node.counts.stale}・済 {node.counts.completed}</small></button> : <button type="button" className={`explorerRow explorerFile ${node.id === selectedId ? "selected" : ""}`} key={node.id} style={{ paddingInlineStart: 26 + node.depth * 16 }} onClick={() => onSelect(node.document)}><span className={`fileStatus status-${node.status}`} aria-hidden="true"/><strong title={node.relativePath}>{node.name}</strong><small>{node.status}</small></button>)}</div></div></div>
  </aside>;
}
