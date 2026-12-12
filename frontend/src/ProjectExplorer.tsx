import { useEffect, useMemo, useRef, useState } from "react";
import type { DocumentSummary } from "../electron/contracts";
import { buildProjectTree, flattenProjectTree, virtualWindow } from "./projectTree";
import { SlidersHorizontal } from "lucide-react";

type Props = {
  documents: DocumentSummary[];
  selectedId: string | null;
  onSelect: (item: DocumentSummary) => void;
  disabled: boolean;
};
const labels: Record<string, string> = {
  confirmed: "確認済み",
  review: "要確認",
  queued: "未処理",
  imported: "未処理",
  error: "読み取りエラー",
  failed: "読み取りエラー",
  processing: "処理中",
  missing: "原本なし",
  stale: "原本変更",
  skipped: "スキップ",
};
const rowHeight = 64;
export function ProjectExplorer({ documents, selectedId, onSelect, disabled }: Props) {
  const [search, setSearch] = useState(""),
    [status, setStatus] = useState("pending"),
    [sort, setSort] = useState<"natural" | "status">("natural");
  const [expanded, setExpanded] = useState(new Set<string>()),
    [show, setShow] = useState(false);
  const [scroll, setScroll] = useState(0),
    [height, setHeight] = useState(500);
  const viewport = useRef<HTMLDivElement>(null);
  const completed = documents.filter((d) => d.status === "confirmed").length;
  const remaining = documents.length - completed;
  const filter = status === "pending" && !remaining ? "all" : status;
  const numbers = useMemo(() => new Map(documents.map((d, i) => [d.id, i + 1])), [documents]);
  const rows = useMemo(() => {
    const tree = buildProjectTree(
      filter === "pending" ? documents.filter((d) => d.status !== "confirmed") : documents,
    );
    return flattenProjectTree(tree, {
      search,
      statuses: new Set(filter === "all" || filter === "pending" ? [] : [filter]),
      sort,
      expanded,
    });
  }, [documents, filter, search, sort, expanded]);
  const slice = virtualWindow(rows, scroll, height, rowHeight);
  useEffect(() => {
    const element = viewport.current!;
    const observer = new ResizeObserver(([e]) => setHeight(e.contentRect.height));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const element = viewport.current!,
      i = rows.findIndex((r) => r.id === selectedId);
    if (
      i >= 0 &&
      (i * rowHeight < element.scrollTop || (i + 1) * rowHeight > element.scrollTop + element.clientHeight)
    )
      element.scrollTop = Math.max(0, i * rowHeight - element.clientHeight / 2);
  }, [selectedId, rows]);
  return (
    <aside className="queue" aria-label="回答キュー">
      <div className="section-head">
        <span className="eyebrow">確認キュー</span>
        <h2>{documents.length}件の回答</h2>
        <p className="summary">
          <b>{completed}件完了</b>・残り{remaining}件
        </p>
        <div
          className="progress"
          role="progressbar"
          aria-label="確認進捗"
          aria-valuemax={documents.length}
          aria-valuenow={completed}
        >
          <span style={{ width: `${documents.length ? (completed / documents.length) * 100 : 0}%` }} />
        </div>
      </div>
      <div className="filters">
        {[
          ["pending", `未完了 ${remaining}`],
          ["all", `すべて ${documents.length}`],
        ].map(([key, label]) => (
          <button
            key={key}
            className={`chip ${filter === key ? "active" : ""}`}
            onClick={() => {
              setStatus(key);
              setSearch("");
            }}
          >
            {label}
          </button>
        ))}
        <button
          className="chip"
          aria-label="絞り込みと並べ替え"
          aria-expanded={show}
          onClick={() => setShow(!show)}
        >
          <SlidersHorizontal size={14} />
        </button>
      </div>
      {show && (
        <div className="search">
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ファイルを検索"
            aria-label="ファイルを検索"
          />
          <select value={filter} onChange={(e) => setStatus(e.target.value)} aria-label="状態フィルター">
            <option value="all">すべて</option>
            <option value="pending">未完了</option>
            {Object.entries(labels).map(([k, v]) => (
              <option value={k} key={k}>
                {v}
              </option>
            ))}
          </select>
          <select aria-label="並び順" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
            <option value="natural">自然順</option>
            <option value="status">状態順</option>
          </select>
        </div>
      )}
      <div className="response-list" ref={viewport} onScroll={(e) => setScroll(e.currentTarget.scrollTop)}>
        <div style={{ height: slice.totalHeight, position: "relative" }}>
          <div style={{ position: "absolute", insetInline: 0, top: slice.offset }}>
            {slice.rows.map((node) =>
              node.kind === "folder" ? (
                <button
                  key={node.id}
                  className="response"
                  onClick={() =>
                    setExpanded((prev) => {
                      const next = new Set(prev);
                      next.has(node.relativePath)
                        ? next.delete(node.relativePath)
                        : next.add(node.relativePath);
                      return next;
                    })
                  }
                >
                  <span className="num">{expanded.has(node.relativePath) ? "▾" : "▸"}</span>
                  <span>
                    <b title={node.relativePath}>{node.name}</b>
                    <small>
                      {node.counts.total}件・未完了 {node.counts.total - node.counts.completed}件
                    </small>
                  </span>
                </button>
              ) : (
                <button
                  key={node.id}
                  disabled={disabled}
                  className={`response ${selectedId === node.id ? "active" : ""}`}
                  aria-current={selectedId === node.id}
                  onClick={() => onSelect(node.document)}
                  title={node.relativePath}
                >
                  <span className="num">{numbers.get(node.id)}</span>
                  <span>
                    <b>{node.name}</b>
                    <small>
                      {labels[node.status] ?? node.status} ・ {node.document.pageCount || 1}ページ
                    </small>
                  </span>
                  <span className={`dot ${node.status === "confirmed" ? "ok" : node.status}`} />
                </button>
              ),
            )}
          </div>
        </div>
      </div>
    </aside>
  );
}
