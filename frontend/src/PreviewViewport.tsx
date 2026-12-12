import { PointerEvent, ReactNode, WheelEvent, useCallback, useEffect, useRef, useState } from "react";
import { AnnotationOverlay, AnnotationRegion, AnnotationTool } from "./AnnotationOverlay";

export function PreviewViewport(props: {
  locked?: boolean;
  title: string;
  subtitle: string;
  review?: ReactNode;
  page: number;
  pageCount: number;
  media: ReactNode;
  regions: AnnotationRegion[];
  selectedId?: string;
  onPageChange: (page: number) => void;
  onSelect: (id?: string) => void;
  onCreate: Parameters<typeof AnnotationOverlay>[0]["onCreate"];
  onChange: Parameters<typeof AnnotationOverlay>[0]["onChange"];
  onDelete: Parameters<typeof AnnotationOverlay>[0]["onDelete"];
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [tool, setTool] = useState<AnnotationTool>(props.regions.length ? "select" : "scalar");
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [space, setSpace] = useState(false);
  const panStart = useRef<{ x: number; y: number; panX: number; panY: number } | undefined>(undefined);

  const [fitPage, setFitPage] = useState(false);
  const fit = useCallback(() => {
    const container = viewport.current;
    const img = container?.querySelector("img");
    if (!container || !img?.naturalWidth || !container.clientWidth) return;
    const style = getComputedStyle(container);
    const width = container.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const height = container.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    if (width < 3 || height < 3) return;
    const scaledWidth = Math.min(width, ((height - 2) * img.naturalWidth) / img.naturalHeight + 2);
    setZoom(scaledWidth / Math.min(650, width));
    setPan({ x: 0, y: 0 });
    setFitPage(true);
    container.scrollTo(0, 0);
  }, []);
  useEffect(() => {
    if (!fitPage || !viewport.current) return;
    const observer = new ResizeObserver(fit);
    observer.observe(viewport.current);
    return () => observer.disconnect();
  }, [fitPage, fit]);
  function zoomBy(factor: number) {
    setFitPage(false);
    setZoom((value) =>
      factor > 1
        ? Math.max(value, Math.min(8, value * factor))
        : Math.min(value, Math.max(0.1, value * factor)),
    );
  }
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (
        props.locked ||
        event.isComposing ||
        event.keyCode === 229 ||
        (event.target as HTMLElement)?.matches('input,textarea,select,[contenteditable="true"]')
      )
        return;
      if (event.code === "Space" && !(event.target instanceof HTMLButtonElement)) {
        event.preventDefault();
        setSpace(true);
      }
      if (event.key === "v") setTool("select");
      if (event.key === "r") setTool("scalar");
      if (event.key === "t") setTool("table");
      if (event.key === "0") fit();
    };
    const up = (event: KeyboardEvent) => {
      if (event.code === "Space") setSpace(false);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [fit, props.locked]);

  const wheel = (event: WheelEvent) => {
    if (props.locked || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    const factor = event.deltaY < 0 ? 1.1 : 0.9;
    zoomBy(factor);
  };
  const pointerDown = (event: PointerEvent) => {
    if (props.locked || !(space || tool === "pan" || (props.review && event.target === event.currentTarget)))
      return;
    event.currentTarget.setPointerCapture(event.pointerId);
    panStart.current = { x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y };
  };
  const pointerMove = (event: PointerEvent) => {
    if (!panStart.current) return;
    setPan({
      x: panStart.current.panX + event.clientX - panStart.current.x,
      y: panStart.current.panY + event.clientY - panStart.current.y,
    });
  };
  const pointerUp = (event: PointerEvent) => {
    panStart.current = undefined;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };

  return (
    <div className="preview-shell">
      <div className="annotation-toolbar" role="toolbar" aria-label="アノテーションツール">
        <div className="file-head">
          <div className="file-name" title={props.title}>
            {props.title}
          </div>
          <div className="page-info">{props.subtitle}</div>
        </div>
        {!props.review &&
          (["select", "scalar", "table", "pan"] as AnnotationTool[]).map((value) => (
            <button key={value} className={tool === value ? "active" : ""} onClick={() => setTool(value)}>
              {{ select: "選択", scalar: "項目", table: "表", pan: "移動" }[value]}
            </button>
          ))}
        <button onClick={() => zoomBy(1 / 1.1)} aria-label="縮小">
          −
        </button>
        <span>{Math.round(zoom * 100)}%</span>
        <button onClick={() => zoomBy(1.1)} aria-label="拡大">
          ＋
        </button>
        <button onClick={fit} aria-label="画面に合わせる" title="画面に合わせる">
          □
        </button>
        {props.pageCount > 1 && (
          <>
            <button disabled={props.page <= 1} onClick={() => props.onPageChange(props.page - 1)}>
              前頁
            </button>
            <span>
              {props.page}/{props.pageCount}
            </span>
            <button
              disabled={props.page >= props.pageCount}
              onClick={() => props.onPageChange(props.page + 1)}
            >
              次頁
            </button>
          </>
        )}
      </div>
      {!props.review && !props.regions.length && (
        <div className="annotation-guide">画像上をドラッグして最初の項目を作成</div>
      )}
      <div
        ref={viewport}
        className={`preview-viewport ${space || tool === "pan" ? "is-panning" : ""}`}
        onWheel={wheel}
        onPointerDown={pointerDown}
        onPointerMove={pointerMove}
        onPointerUp={pointerUp}
        onPointerCancel={pointerUp}
      >
        <div
          className="page-surface"
          onLoad={fitPage ? fit : undefined}
          style={{
            width: `min(${650 * zoom}px, ${zoom * 100}%)`,
            transform: `translate(${pan.x}px, ${pan.y}px)`,
          }}
        >
          {props.media}
          {props.review ?? (
            <AnnotationOverlay {...props} disabled={props.locked} tool={space ? "pan" : tool} />
          )}
        </div>
      </div>
    </div>
  );
}
