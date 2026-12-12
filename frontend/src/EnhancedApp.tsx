import { isWeb, uploadFile } from "./web";
import "./web.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  LockKeyhole,
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Download,
  FilePlus2,
  FolderOpen,
  KeyRound,
  Loader2,
  ScanText,
  Table2,
} from "lucide-react";
import type {
  AiProvider,
  DocumentSummary,
  ExportMode,
  ReviewItem,
  TableView,
  TemplateRegion,
  TemplateView,
  WorkspaceSummary,
} from "../electron/contracts";
import { ProjectExplorer } from "./ProjectExplorer";
import { PreviewViewport } from "./PreviewViewport";
import type { AnnotationRegion } from "./AnnotationOverlay";
import { validateTableGuides } from "./annotationGeometry";
import { useAnnotationEditor } from "./useAnnotationEditor";
import { indexFields, type Edit, type Field } from "./review";
import { ReviewFields } from "./ReviewFields";
import type { z } from "zod";
import type { aggregateDefinitionSchema } from "../electron/contracts";

type Dashboard = {
  exportBlockReason?: string | null;
  workspace: WorkspaceSummary;
  documents: DocumentSummary[];
  review: ReviewItem[];
  tables: TableView[];
};
type AggregateDefinition = z.infer<typeof aggregateDefinitionSchema>;
const providerModels: Record<AiProvider, string> = {
  openai: "gpt-4.1-mini",
  gemini: "gemini-2.5-flash",
  claude: "claude-sonnet-4-5",
};
const api = () => {
  if (!window.ocrApp) throw new Error("Electronアプリから起動してください。");
  return window.ocrApp;
};

const toAnnotationRegion = (region: TemplateRegion): AnnotationRegion => ({
  id: region.id,
  kind: region.kind,
  page: (region.page ?? 0) + 1,
  box: { x: region.bbox.x, y: region.bbox.y, width: region.bbox.w, height: region.bbox.h },
  label: region.label,
  bodyTop: region.config.table?.bodyTop ?? 0.2,
  columns:
    region.kind === "table" ? region.config.table?.columns.slice(1).map((column) => column.x) : undefined,
});
function updateTableGuides(
  region: TemplateRegion,
  bodyTop: number | undefined,
  boundaries: number[] | undefined,
): TemplateRegion {
  const table = region.config.table;
  if (!table) return region;
  const nextBody = bodyTop ?? table.bodyTop;
  if (
    validateTableGuides(nextBody, boundaries ?? table.columns.slice(1).map((column) => column.x), 0.01).length
  )
    return region;
  let columns = table.columns;
  if (boundaries) {
    const starts = [0, ...boundaries];
    if (starts.length !== columns.length) return region;
    columns = columns.map((column, index) => ({
      ...column,
      x: starts[index],
      w: (starts[index + 1] ?? 1) - starts[index],
    }));
  }
  return { ...region, config: { ...region.config, table: { ...table, bodyTop: nextBody, columns } } };
}
function validateReadyRegions(regions: TemplateRegion[]): void {
  for (const region of regions) {
    if (region.bbox.w < 0.005 || region.bbox.h < 0.005)
      throw new Error(`${region.label}: 領域が小さすぎます`);
    if (region.kind !== "table") continue;
    const table = region.config.table;
    if (!table) throw new Error(`${region.label}: 表設定がありません`);
    const errors = validateTableGuides(
      table.bodyTop,
      table.columns.slice(1).map((column) => column.x),
      0.01,
    );
    if (errors.length) throw new Error(`${region.label}: ${errors.join(" ")}`);
    const end = table.columns.at(-1)!.x + table.columns.at(-1)!.w;
    if (
      Math.abs(table.columns[0].x) > 1e-6 ||
      Math.abs(end - 1) > 1e-6 ||
      table.columns.some(
        (column, index) =>
          column.w < 0.01 ||
          (index > 0 && Math.abs(table.columns[index - 1].x + table.columns[index - 1].w - column.x) > 1e-6),
      )
    )
      throw new Error(`${region.label}: 列は重ならず表幅全体を覆う必要があります`);
  }
}

export default function EnhancedApp() {
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(isWeb ? "" : "ワークスペースを作成または開いてください");
  const [tab, setTab] = useState<"template" | "metadata">("metadata");
  const [modal, setModal] = useState<"table" | "cloud" | "export" | "settings" | null>(null);
  const [workspaceDialog, setWorkspaceDialog] = useState<{
    mode: "create" | "createHere";
    directory?: string;
  } | null>(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [annotationPage, setAnnotationPage] = useState(1);
  const [templates, setTemplates] = useState<TemplateView[]>([]);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [undoStack, setUndoStack] = useState<Edit[]>([]),
    [redoStack, setRedoStack] = useState<Edit[]>([]);
  const [onlyPending, setOnlyPending] = useState(true),
    [focused, setFocused] = useState<string>();
  const [pane, setPane] = useState("document"),
    [menu, setMenu] = useState(false),
    [help, setHelp] = useState(false);
  const [alert, setAlert] = useState(""),
    [toast, setToast] = useState("");
  const [scopePath, setScopePath] = useState("");
  const groups = useMemo(
    () => indexFields(dashboard?.review ?? [], dashboard?.tables ?? [], templates),
    [dashboard, templates],
  );
  const documents = useMemo(
    () =>
      (dashboard?.documents ?? [])
        .map((d) => {
          const values = groups.get(d.id) ?? [];
          if (!["review", "confirmed", "corrected"].includes(d.status)) return d;
          return {
            ...d,
            status:
              values.length &&
              values.every(
                (f) =>
                  f.status !== "review" && (!f.required || !!f.value.trim()) && edits[f.id] === undefined,
              )
                ? "confirmed"
                : "review",
          };
        })
        .sort((a, b) => a.relativePath.localeCompare(b.relativePath, "ja", { numeric: true })),
    [groups, dashboard, edits],
  );
  const document = documents.find((d) => d.id === selected) ?? documents[0];
  const index = documents.findIndex((d) => d.id === document?.id);
  const fields = groups.get(document?.id) ?? [];
  const isPending = (field: Field) =>
    field.status === "review" || (field.required && !field.value.trim()) || edits[field.id] !== undefined;
  const pending = fields.filter(isPending);
  const remaining = documents.filter((d) => d.status !== "confirmed").length;
  const dirty = Object.keys(edits).length > 0;
  const block = dirty
    ? "変更中の値を確定するか、変更を破棄してください"
    : (dashboard?.exportBlockReason ?? (remaining ? `残り${remaining}件を確認すると書き出せます` : null));
  const visible = (onlyPending && pending.length ? pending : [...fields]).sort(
    (a, b) => Number(isPending(b)) - Number(isPending(a)) || a.confidence - b.confidence,
  );
  const active = visible.find((f) => f.id === focused) ?? visible[0];
  const editing = tab === "template";
  const queue = (id: string) => {
    if (dirty || busy) return;
    setSelected(id);
    setPane("document");
    setMenu(false);
    setFocused(undefined);
    setAnnotationPage(1);
    setAlert("");
    setTab(groups.has(id) ? "metadata" : "template");
  };
  const previewKey = useRef("");
  const request = useRef(0);
  async function refresh() {
    const id = ++request.current;
    const next = await api().getDashboard();
    if (id !== request.current) return next;
    setDashboard(next);
    setSelected((current) =>
      current && next.documents.some((d) => d.id === current) ? current : (next.documents[0]?.id ?? null),
    );
    return next;
  }
  const fileInput = useRef<HTMLInputElement>(null);
  const [uploadProgress, setUploadProgress] = useState("");
  useEffect(() => {
    if (!isWeb) return;
    let cancelled = false;
    api()
      .getDashboard()
      .then((next) => {
        if (cancelled) return;
        const first = next.documents[0];
        setDashboard(next);
        setSelected(first?.id ?? null);
        setTab(first && indexFields(next.review, next.tables, []).has(first.id) ? "metadata" : "template");
      })
      .catch((error) => {
        if (!cancelled) setAlert(String(error));
      });
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    if (isWeb && !dashboard) return;
    return api().onTreePatches(() => void refresh().catch((e) => setAlert(String(e))));
  }, [!!dashboard]);
  useEffect(() => {
    if (dashboard) {
      setToast(message);
      const timer = setTimeout(() => setToast(""), 2400);
      return () => clearTimeout(timer);
    }
  }, [message, dashboard?.workspace.id]);
  useEffect(() => {
    setFocused(undefined);
    setSelectedRegion(undefined);
    setOnlyPending(true);
    setUndoStack([]);
    setRedoStack([]);
  }, [document?.id]);
  useEffect(() => {
    if (!document) return;
    let cancelled = false;
    setPreviewUrl("");
    const key = document.id + "-" + annotationPage;
    previewKey.current = key;
    api()
      .previewUrl(document.id, annotationPage - 1)
      .then((url) => {
        if (cancelled) return;
        setPreviewUrl(url);
        if (document.mimeType === "application/pdf") return refresh();
      })
      .catch((e) => {
        if (!cancelled) setAlert(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [document?.id, annotationPage, document?.status === "stale", document?.status === "missing"]);
  useEffect(() => {
    if (dashboard)
      api()
        .getTemplates()
        .then(setTemplates)
        .catch((e) => setAlert(String(e)));
  }, [dashboard?.workspace.id]);
  useEffect(() => {
    if (active && tab !== "template" && !focused) setAnnotationPage(active.page);
  }, [active?.id, tab, focused, active?.page]);
  function chooseField(field: Field) {
    setFocused(field.id);
    setAnnotationPage(field.page);
  }
  function setValue(field: Field, value: string) {
    if (!pending.length && value !== field.value) setOnlyPending(false);
    setEdits((prev) => {
      const next = { ...prev };
      if (value === field.value) delete next[field.id];
      else next[field.id] = value;
      return next;
    });
  }
  function navigateDocument(offset: number) {
    const next = documents[index + offset];
    if (next) queue(next.id);
  }
  async function skipCurrent() {
    if (!document || busy || dirty) return;
    await act(async () => {
      await api().markDocument({ documentId: document.id, status: "skipped" });
      await refresh();
      navigateDocument(1);
    }, "スキップしました。書き出すには再度読み取ってください");
  }
  async function confirm(field: Field, value: string) {
    const status = value === field.value ? "confirmed" : "corrected";
    await act(async () => {
      const correctionId = await api().correct({ resultId: field.id, value, status });
      setUndoStack((prev) => [
        ...prev,
        {
          id: field.id,
          before: field.value,
          after: value,
          beforeStatus: field.status,
          afterStatus: status,
          correctionId,
        },
      ]);
      setRedoStack([]);
      setValue(field, field.value);
      setFocused(undefined);
      await refresh();
    }, "確認結果を保存しました");
  }
  async function history(redo: boolean) {
    const item = (redo ? redoStack : undoStack).at(-1);
    if (!item || busy || dirty || !fields.some((f) => f.id === item.id)) return;
    await act(
      async () => {
        const correctionId = await api().correct({
          resultId: item.id,
          value: redo ? item.after : item.before,
          status: redo ? item.afterStatus : item.beforeStatus,
          undoOf: item.correctionId,
        });
        (redo ? setRedoStack : setUndoStack)((prev) => prev.slice(0, -1));
        (redo ? setUndoStack : setRedoStack)((prev) => [...prev, { ...item, correctionId }]);
        setOnlyPending(false);
        setFocused(item.id);
        await refresh();
        requestAnimationFrame(() =>
          window.document.getElementById("field-" + item.id)?.scrollIntoView({ block: "nearest" }),
        );
      },
      redo ? "訂正をやり直しました" : "訂正を元に戻しました",
    );
  }
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (
        busy ||
        modal ||
        help ||
        event.isComposing ||
        event.keyCode === 229 ||
        (event.target as HTMLElement)?.matches("input, textarea, select, [contenteditable=true]")
      )
        return;
      const k = event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && (k === "z" || k === "y")) {
        if (!editing) {
          event.preventDefault();
          void history(k === "y" || event.shiftKey);
        }
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (k === "s") {
        event.preventDefault();
        void skipCurrent();
      }
      if (k === "arrowright" || k === "pagedown") {
        event.preventDefault();
        navigateDocument(1);
      }
      if (k === "arrowleft" || k === "pageup") {
        event.preventDefault();
        navigateDocument(-1);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const draftTemplate = useMemo(
    () =>
      templates.find((template) => template.sourceDocumentId === document?.id && template.status === "draft"),
    [templates, document?.id],
  );
  const sourceTemplate = useMemo(
    () =>
      draftTemplate ??
      templates.find((template) => template.sourceDocumentId === document?.id && template.status === "ready"),
    [templates, document?.id, draftTemplate],
  );
  const initialRegions = useMemo(() => sourceTemplate?.regions ?? [], [sourceTemplate]);
  const draftId = useRef<string | undefined>(undefined);
  useEffect(() => {
    draftId.current = draftTemplate?.id;
  }, [document?.id, draftTemplate?.id]);
  const saveDraft = useCallback(
    async (next: TemplateRegion[]) => {
      if (!document || !next.length) return;
      const saved = await api().saveTemplate({
        id: draftId.current,
        name: "作業中テンプレート",
        scopePath: sourceTemplate?.scopePath ?? "",
        sourceDocumentId: document.id,
        status: "draft",
        regions: next,
      });
      draftId.current = saved.id;
      setTemplates((current) => [saved, ...current.filter((template) => template.id !== saved.id)]);
    },
    [document?.id, sourceTemplate?.scopePath],
  );
  const editorResetKey = `${document?.id ?? "none"}:${sourceTemplate ? "template" : "empty"}`;
  const {
    regions,
    setRegions,
    selectedId: selectedRegion,
    setSelectedId: setSelectedRegion,
    undo: undoAnnotation,
    redo: redoAnnotation,
    cancelAutosave: cancelAnnotationAutosave,
  } = useAnnotationEditor<TemplateRegion>(
    initialRegions,
    saveDraft,
    editorResetKey,
    tab === "template" && !busy && !modal && !help,
  );

  useEffect(() => {
    setScopePath(sourceTemplate?.scopePath ?? "");
  }, [document?.id, sourceTemplate?.scopePath]);
  async function act(task: () => Promise<void>, success?: string) {
    setBusy(true);
    setAlert("");
    try {
      await task();
      if (success) setMessage(success);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "処理に失敗しました";
      setAlert(reason);
      setMessage(reason);
    } finally {
      setBusy(false);
    }
  }
  async function createWorkspaceAt(directory: string, name: string) {
    await act(async () => {
      await api().createWorkspace({ directory, name });
      await refresh();
      setTab("template");
      setWorkspaceDialog(null);
    }, "ワークスペースを作成しました");
  }
  async function openWorkspace() {
    const directory = await api().chooseWorkspace("open");
    if (!directory) {
      setMessage("フォルダー選択をキャンセルしました");
      return;
    }
    await act(async () => {
      const inspected = await api().inspectWorkspace(directory);
      if (inspected.kind !== "workspace") {
        setWorkspaceDialog({ mode: "createHere", directory });
        setMessage("選択したフォルダーはワークスペースではありません");
        return;
      }
      await api().openWorkspace({ directory });
      const data = await refresh();
      setTab(data.review.length || data.tables.length ? "metadata" : "template");
    }, "ワークスペースを開きました");
  }
  async function rescan() {
    await act(async () => {
      await api().scanProject();
      await refresh();
    }, "フォルダーを再スキャンしました");
  }

  async function saveAndApply() {
    if (!document || !regions.length || busy || dirty) return;
    cancelAnnotationAutosave();
    await act(async () => {
      validateReadyRegions(regions);
      const scope = scopePath
        .trim()
        .replace(/\\/g, "/")
        .replace(/^\/+|\/+$/g, "");
      const template = await api().saveTemplate({
        name: scope ? scope + "テンプレート" : "既定テンプレート",
        scopePath: scope,
        sourceDocumentId: document.id,
        status: "ready",
        regions: regions.map((region) => ({
          ...region,
          config: { ...region.config, engine: "local" as const },
        })),
      });
      setTemplates(await api().getTemplates());
      try {
        const result = await api().applyTemplate({ templateId: template.id, currentDocumentId: document.id });
        setTab("metadata");
        setMessage(result.processed + "件の読み取りが完了しました");
      } finally {
        setUndoStack([]);
        setRedoStack([]);
        await refresh();
      }
    });
  }
  async function addFiles(files: File[]) {
    if (!files.length || busy || dirty) return;
    setMenu(false);
    await act(async () => {
      const uploaded: string[] = [];
      const failures: string[] = [];
      try {
        for (const [index, file] of files.entries()) {
          setUploadProgress(`追加中 ${index + 1}/${files.length}`);
          try {
            await uploadFile(file);
            uploaded.push(file.name);
          } catch (error) {
            failures.push(file.name + " — " + (error instanceof Error ? error.message : String(error)));
          }
        }
        if (uploaded.length) {
          setUploadProgress("一覧を更新中");
          await api().scanProject();
          const next = await refresh();
          const added =
            next.documents.find((d) => d.originalName.normalize() === uploaded[0].normalize()) ??
            next.documents.find((d) => !documents.some((old) => old.id === d.id));
          if (added) {
            queue(added.id);
          }
          setMessage(uploaded.length + "件の帳票を追加しました");
        }
        if (failures.length) setAlert(failures.join("\n"));
      } finally {
        setUploadProgress("");
      }
    });
  }
  const uploadButton = isWeb && (
    <>
      <input
        hidden
        ref={fileInput}
        type="file"
        accept=".pdf,.png,.jpg,.jpeg"
        multiple
        aria-label="追加する帳票"
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          void addFiles(files);
        }}
      />
      <button
        className={document ? "add-files" : "add-files primary"}
        disabled={busy || dirty}
        onClick={() => fileInput.current?.click()}
      >
        <FilePlus2 size={16} />
        <span aria-live="polite">{uploadProgress || "帳票を追加"}</span>
      </button>
    </>
  );
  if (isWeb && !dashboard)
    return (
      <main className="welcome">
        <div className="welcomeCard">
          <div className="welcomeLogo">F</div>
          <h1>Formwise</h1>
          {alert ? (
            <>
              <p role="alert">{alert}</p>
              <button className="primary" onClick={() => window.location.reload()}>
                再読み込み
              </button>
            </>
          ) : (
            <p role="status">帳票を読み込んでいます…</p>
          )}
        </div>
      </main>
    );
  if (!dashboard)
    return (
      <main className="welcome">
        <div className="welcomeCard">
          <div className="welcomeLogo">F</div>
          <h1>Formwise</h1>
          <p>帳票・抽出結果・訂正履歴を端末内で管理します。</p>
          <button className="primary" disabled={busy} onClick={() => setWorkspaceDialog({ mode: "create" })}>
            <FilePlus2 />
            新しいワークスペースを作成
          </button>
          <button disabled={busy} onClick={openWorkspace}>
            <FolderOpen />
            既存ワークスペースを開く
          </button>
          <small role="status">{message}</small>
        </div>
        {workspaceDialog && (
          <WorkspaceDialog
            request={workspaceDialog}
            busy={busy}
            close={() => setWorkspaceDialog(null)}
            create={createWorkspaceAt}
          />
        )}
      </main>
    );
  const overlays = new Map<string, Field>();
  for (const field of fields) {
    if (!field.bbox || field.page !== annotationPage) continue;
    const existing = overlays.get(field.regionId);
    if (!existing || (isPending(field) && !isPending(existing))) overlays.set(field.regionId, field);
  }
  function jump(field: Field) {
    if (!visible.some((f) => f.id === field.id)) setOnlyPending(false);
    chooseField(field);
    setPane("fields");
    requestAnimationFrame(() =>
      window.document.getElementById("field-" + field.id)?.scrollIntoView({ block: "nearest" }),
    );
  }
  const overlay = (
    <>
      {[...overlays.values()].map((field) => {
        const b = field.bbox!;
        return (
          <button
            key={field.regionId}
            className={`box ${isPending(field) ? (field.raw.trim() ? "warn" : "err") : ""} ${active?.regionId === field.regionId ? "current" : ""}`}
            style={{
              left: b.x * 100 + "%",
              top: b.y * 100 + "%",
              width: b.w * 100 + "%",
              height: b.h * 100 + "%",
            }}
            title={field.label + "　" + field.value}
            aria-label={`${field.number} ${field.label}`}
            onClick={() => jump(field)}
          >
            <span>{field.number}</span>
          </button>
        );
      })}
      <div className="legend">
        <span>
          <i />
          確認済み
        </span>
        <span>
          <i className="w" />
          要確認
        </span>
        <span>
          <i className="e" />
          空欄
        </span>
      </div>
    </>
  );
  const blocked = busy || !!block || !documents.length;
  return (
    <div className={`app show-${pane} ${isWeb ? "web-app" : ""}`}>
      <header className="top">
        <div className="logo">
          <span className="logo-mark">F</span>Formwise
        </div>
        <div className="crumb sidebarFoot" title={dashboard.workspace.directory}>
          プロジェクト / <b>{dashboard.workspace.name}</b>
        </div>
        <div className="top-actions">
          {document && uploadButton}
          <button
            className="primary"
            disabled={blocked}
            title={block ?? "確認済みの結果をCSVに書き出す"}
            onClick={() => setModal("export")}
          >
            CSV出力
          </button>
          <button className="ghost" onClick={() => setHelp(true)}>
            ヘルプ
          </button>
          <button
            className="icon-btn"
            aria-label="その他の操作"
            aria-expanded={menu}
            onClick={() => setMenu(!menu)}
          >
            •••
          </button>
          {menu && (
            <div className="menu" onClick={() => setMenu(false)}>
              <button onClick={rescan} disabled={busy}>
                フォルダーを再スキャン
              </button>
              {!isWeb && (
                <>
                  <button onClick={() => setModal("settings")}>AI設定</button>
                  <button onClick={() => setModal("cloud")} disabled={!document || busy || dirty}>
                    AI領域抽出
                  </button>
                </>
              )}
              <button onClick={skipCurrent} disabled={!document || busy || dirty}>
                スキップ
              </button>
              <button onClick={() => setHelp(true)}>操作方法</button>
            </div>
          )}
        </div>
      </header>
      <nav className="steps" aria-label="処理ステップ">
        {["テンプレート", "読み取り", "内容を確認", "書き出し"].map((label, i) => {
          const stage = modal === "export" ? 3 : busy && !uploadProgress && editing ? 1 : editing ? 0 : 2;
          return (
            <button
              key={label}
              className={`step ${i < stage ? "done" : i === stage ? "active" : ""}`}
              aria-current={i === stage ? "step" : undefined}
              disabled={!document || busy || (i === 3 && blocked) || (i < 2 && dirty)}
              onClick={() => {
                if (i === 3) setModal("export");
                else {
                  setPane("fields");
                  setTab(i < 2 ? "template" : "metadata");
                  if (i === 1) setMessage("読み取り範囲を確認し、「確定して全件OCR」を押してください");
                }
              }}
            >
              <span className="step-num">{i < stage ? "✓" : i + 1}</span>
              <span className="step-label">{label}</span>
            </button>
          );
        })}
      </nav>
      {(!isWeb || document) && (
        <div className="mobile-tabs">
          {[
            ["queue", "回答一覧"],
            ["document", "原本"],
            ["fields", editing ? "テンプレート" : `抽出項目 ${pending.length}`],
          ].map(([key, label]) => (
            <button
              disabled={dirty && key === "queue"}
              className={pane === key ? "active" : ""}
              key={key}
              onClick={() => setPane(key)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {isWeb && alert && (
        <div role="alert" className="notice error web-error">
          <span>{alert}</span>
          <button onClick={() => setAlert("")}>閉じる</button>
        </div>
      )}
      {isWeb && !document ? (
        <div className="empty web-empty">
          <FilePlus2 size={38} />
          <h2>読み取る帳票を追加してください</h2>
          <p>
            PDF・PNG・JPEGを複数選択できます（1ファイル50MBまで）。
            <br />
            帳票と読み取り結果はWeb版を起動した端末に保存されます。
          </p>
          {uploadButton}
        </div>
      ) : !document ? (
        <div className="empty">
          <FolderOpen />
          <h2>対応する帳票がありません</h2>
          <p>このフォルダーにPDF、PNG、JPEGを追加してください。</p>
          <button className="primary" onClick={rescan}>
            再スキャン
          </button>
        </div>
      ) : (
        <div className="layout">
          <ProjectExplorer
            documents={documents}
            selectedId={document.id}
            onSelect={(d) => queue(d.id)}
            disabled={busy || dirty}
          />
          <main className="viewer">
            <PreviewViewport
              locked={busy || !!modal || help || !previewUrl}
              key={document.id + "-" + editing}
              title={document.originalName}
              subtitle={`回答 ${index + 1} ・ ${annotationPage} / ${document.pageCount || 1}ページ`}
              page={annotationPage}
              pageCount={document.pageCount}
              media={
                previewUrl && previewKey.current === document.id + "-" + annotationPage ? (
                  <img src={previewUrl} draggable={false} alt={document.originalName} />
                ) : (
                  <div className="emptyPane">
                    {document.status === "missing" ? "原本が見つかりません" : "原本を読み込み中"}
                  </div>
                )
              }
              regions={regions.map(toAnnotationRegion)}
              selectedId={selectedRegion}
              onPageChange={setAnnotationPage}
              onSelect={setSelectedRegion}
              review={editing ? undefined : overlay}
              onCreate={(created) => {
                let index = regions.length + 1;
                while (regions.some((r) => r.key === "field_" + index)) index++;
                const next: TemplateRegion = {
                  id: crypto.randomUUID(),
                  page: created.page - 1,
                  key: `field_${index}`,
                  label: `項目${index}`,
                  kind: created.kind,
                  bbox: { x: created.box.x, y: created.box.y, w: created.box.width, h: created.box.height },
                  config:
                    created.kind === "table"
                      ? {
                          lang: "jpn+eng",
                          engine: "local",
                          required: false,
                          table: {
                            header: "single",
                            bodyTop: created.bodyTop ?? 0.2,
                            columns: [
                              { key: "column_1", label: "列1", x: 0, w: 0.5 },
                              { key: "column_2", label: "列2", x: 0.5, w: 0.5 },
                            ],
                          },
                        }
                      : { lang: "jpn+eng", engine: "local", required: false },
                };
                setRegions((current) => [...current, next]);
                setTab("template");
              }}
              onChange={(id, patch) =>
                setRegions((current) =>
                  current.map((region) => {
                    if (region.id !== id) return region;
                    const next = {
                      ...region,
                      bbox: patch.box
                        ? { x: patch.box.x, y: patch.box.y, w: patch.box.width, h: patch.box.height }
                        : region.bbox,
                    };
                    return next.kind === "table"
                      ? updateTableGuides(next, patch.bodyTop, patch.columns)
                      : next;
                  }),
                )
              }
              onDelete={(id) => {
                setRegions((current) => current.filter((region) => region.id !== id));
                setSelectedRegion(undefined);
              }}
            />
          </main>
          <aside className="inspector" aria-label="抽出項目">
            <div className="section-head">
              <span className="eyebrow">回答 {index + 1}</span>
              <h2>{editing ? "テンプレートを設定" : "抽出内容を確認"}</h2>
              <p className="summary">
                {editing
                  ? "原本上をドラッグして読み取り範囲を囲んでください"
                  : "原本と照合して値を確定してください"}
              </p>
            </div>
            <div className="inspector-body">
              {!isWeb && alert && (
                <div className="notice error" role="alert">
                  {alert}
                  <button onClick={() => setAlert("")}>閉じる</button>
                </div>
              )}
              {editing ? (
                <>
                  <label className="scope">
                    適用フォルダー
                    <input
                      aria-label="適用フォルダー"
                      placeholder="すべてのフォルダー"
                      value={scopePath}
                      onChange={(e) => setScopePath(e.target.value)}
                    />
                  </label>
                  <p className="engine-note">
                    {isWeb
                      ? "一括読み取りはWeb版を起動した端末で実行します。"
                      : "一括読み取りは端末内で実行します。生成AIは「AI領域抽出」で送信先を確認してから使用できます。"}
                  </p>
                  <TemplateEditor regions={regions} setRegions={setRegions} revisions={templates} />
                </>
              ) : (
                <>
                  {pending.length > 0 ? (
                    <div className="notice" role="status">
                      <b>{pending.length}項目の確認が必要です</b>信頼度が低い項目から表示しています。
                    </div>
                  ) : fields.length > 0 && document.status !== "confirmed" ? (
                    <div role="alert" className="notice error">
                      前回の結果を表示しています。原本を確認し、もう一度読み取ってください。
                    </div>
                  ) : fields.length > 0 ? (
                    <div className="success">✓ すべての項目を確認しました</div>
                  ) : (
                    <div className="notice">テンプレートで範囲を指定し、読み取りを実行してください。</div>
                  )}
                  <div className="toggle-row">
                    <button
                      className="toggle"
                      id="reviewToggle"
                      role="switch"
                      disabled={!pending.length}
                      aria-checked={onlyPending && !!pending.length}
                      aria-label="要確認のみ表示"
                      onClick={() => setOnlyPending(!onlyPending)}
                    />
                    <label htmlFor="reviewToggle">要確認のみ</label>
                    <span className="count">
                      {visible.length} / {fields.length}項目
                    </span>
                  </div>
                  <ReviewFields
                    fields={visible}
                    selected={active?.id}
                    select={chooseField}
                    edits={edits}
                    setValue={setValue}
                    confirm={confirm}
                    busy={busy}
                  />
                </>
              )}
            </div>
            <footer className="inspector-footer">
              <div className="edit-actions">
                <button
                  disabled={busy || (!editing && (!undoStack.length || dirty))}
                  onClick={() => (editing ? undoAnnotation() : history(false))}
                >
                  元に戻す
                </button>
                <button
                  disabled={busy || (!editing && (!redoStack.length || dirty))}
                  onClick={() => (editing ? redoAnnotation() : history(true))}
                >
                  やり直す
                </button>
                {!isWeb && (
                  <button disabled={busy || dirty} onClick={() => setModal("cloud")}>
                    <Cloud size={15} />
                    AI領域抽出
                  </button>
                )}
              </div>
              <div className="footer-row">
                {editing ? (
                  <button
                    className="primary"
                    disabled={!regions.length || busy || dirty}
                    onClick={saveAndApply}
                  >
                    {busy ? "読み取り中…" : "確定して全件OCR"}
                  </button>
                ) : (
                  <>
                    <button
                      className="ghost"
                      disabled={busy || dirty || index === 0}
                      onClick={() => navigateDocument(-1)}
                    >
                      前の回答
                    </button>
                    <button
                      className="primary"
                      disabled={
                        busy ||
                        !!pending.length ||
                        (index === documents.length - 1 && blocked && remaining === 0)
                      }
                      onClick={() => {
                        const next =
                          documents.slice(index + 1).find((d) => d.status !== "confirmed") ??
                          documents.find((d) => d.id !== document.id && d.status !== "confirmed");
                        if (next) queue(next.id);
                        else if (!blocked) setModal("export");
                        else setAlert(block ?? "読み取り結果を確認してください");
                      }}
                    >
                      {!blocked ? "書き出しへ" : "確認して次へ"}
                    </button>
                  </>
                )}
              </div>
              <div className="lock">
                {block ? (
                  <>
                    <LockKeyhole size={12} />
                    {block}
                  </>
                ) : (
                  "CSVに書き出せます"
                )}
              </div>
            </footer>
          </aside>
        </div>
      )}
      {toast && (
        <div className="toast show" role="status">
          {toast}
        </div>
      )}
      {help && (
        <Modal title="操作方法" close={() => setHelp(false)}>
          <p>
            「テンプレート」で項目や表を囲み、読み取り範囲と適用フォルダーを確認して「確定して全件OCR」を押します。
          </p>
          <p>
            原本の番号と右側の値を照合し、必要に応じて訂正して「この値で確定」を押します。表では同じ表のセルに同じ番号が付きます。
          </p>
          <p>左右の矢印で回答を移動できます。すべて確認したら「CSV出力」を押します。</p>
        </Modal>
      )}
      {modal === "table" && document && (
        <TableDialog
          document={document}
          close={() => setModal(null)}
          done={async (text) => {
            await refresh();
            setMessage(text);
            setTab("metadata");
            setModal(null);
          }}
        />
      )}{" "}
      {modal === "cloud" && document && (
        <CloudDialog
          key={document.id + "-" + annotationPage + "-" + document.status}
          page={annotationPage - 1}
          document={document}
          close={() => setModal(null)}
          done={async (text) => {
            await refresh();
            setMessage(text);
            setTab("metadata");
            setModal(null);
          }}
        />
      )}{" "}
      {modal === "settings" && <SettingsDialog close={() => setModal(null)} done={setMessage} />}{" "}
      {modal === "export" && (
        <AggregateExportDialog
          close={() => setModal(null)}
          done={(text) => {
            setMessage(text);
            setModal(null);
          }}
        />
      )}
    </div>
  );
}

function TemplateEditor({
  regions,
  setRegions,
  revisions,
}: {
  regions: TemplateRegion[];
  setRegions(value: TemplateRegion[]): void;
  revisions: TemplateView[];
}) {
  const update = (id: string, patch: Partial<TemplateRegion>) =>
    setRegions(regions.map((region) => (region.id === id ? { ...region, ...patch } : region)));
  const defaultTable = {
    header: "single" as const,
    bodyTop: 0.22,
    columns: [
      { key: "item", label: "項目", x: 0, w: 0.45 },
      { key: "quantity", label: "数量", x: 0.45, w: 0.15 },
      { key: "unit_price", label: "単価", x: 0.6, w: 0.2 },
      { key: "amount", label: "金額", x: 0.8, w: 0.2 },
    ],
  };
  if (!regions.length)
    return (
      <div className="emptyPane">
        <ScanText />
        <p>上部の「項目」または「表」を選び、画像上をドラッグして読み取り範囲を囲んでください。</p>
        {revisions[0] && <small>最新revision {revisions[0].revision}</small>}
      </div>
    );
  return (
    <div className="templateFields">
      {regions.map((region) => (
        <section key={region.id}>
          <div>
            <input
              aria-label="項目キー"
              value={region.key}
              onChange={(e) => update(region.id, { key: e.target.value })}
            />
            <input
              aria-label="項目名"
              value={region.label}
              onChange={(e) => update(region.id, { label: e.target.value })}
            />
          </div>
          <div>
            <select
              aria-label="種類"
              value={region.kind}
              onChange={(e) => {
                const kind = e.target.value as "scalar" | "table";
                update(region.id, {
                  kind,
                  config: {
                    ...region.config,
                    table: kind === "table" ? (region.config.table ?? defaultTable) : region.config.table,
                  },
                });
              }}
            >
              <option value="scalar">メタデータ</option>
              <option value="table">表</option>
            </select>
            <input
              aria-label="言語"
              value={region.config.lang}
              onChange={(e) => update(region.id, { config: { ...region.config, lang: e.target.value } })}
            />
          </div>
          {region.kind === "table" && region.config.table && (
            <TableRegionEditor
              region={region}
              update={(config) => update(region.id, { config: { ...region.config, table: config } })}
            />
          )}
          <label className="check">
            <input
              type="checkbox"
              checked={region.config.required}
              onChange={(e) =>
                update(region.id, { config: { ...region.config, required: e.target.checked } })
              }
            />
            必須
          </label>
          <button onClick={() => setRegions(regions.filter((item) => item.id !== region.id))}>削除</button>
        </section>
      ))}
    </div>
  );
}
function TableRegionEditor({
  region,
  update,
}: {
  region: TemplateRegion;
  update(config: NonNullable<TemplateRegion["config"]["table"]>): void;
}) {
  const table = region.config.table!;
  const change = (index: number, patch: Partial<(typeof table.columns)[number]>) =>
    update({
      ...table,
      columns: table.columns.map((column, i) => (i === index ? { ...column, ...patch } : column)),
    });
  return (
    <fieldset className="tableRegionConfig">
      <legend>表の列境界</legend>
      <label>
        見出し
        <select
          aria-label={`${region.label} 見出し`}
          value={table.header}
          onChange={(e) => update({ ...table, header: e.target.value as "none" | "single" })}
        >
          <option value="single">1行</option>
          <option value="none">なし</option>
        </select>
      </label>
      <label>
        本文開始
        <input
          aria-label={`${region.label} 本文開始`}
          type="number"
          min="0"
          max=".9"
          step=".01"
          value={table.bodyTop}
          onChange={(e) => update({ ...table, bodyTop: Number(e.target.value) })}
        />
      </label>
      {table.columns.map((column, index) => (
        <div className="tableColumnConfig" key={index}>
          <input
            aria-label={`表列${index + 1}キー`}
            value={column.key}
            onChange={(e) => change(index, { key: e.target.value })}
          />
          <input
            aria-label={`表列${index + 1}名`}
            value={column.label}
            onChange={(e) => change(index, { label: e.target.value })}
          />
          <input
            aria-label={`表列${index + 1}x`}
            type="number"
            min="0"
            max="1"
            step=".01"
            value={column.x}
            onChange={(e) => change(index, { x: Number(e.target.value) })}
          />
          <input
            aria-label={`表列${index + 1}幅`}
            type="number"
            min=".01"
            max="1"
            step=".01"
            value={column.w}
            onChange={(e) => change(index, { w: Number(e.target.value) })}
          />
        </div>
      ))}
    </fieldset>
  );
}
function WorkspaceDialog({
  request,
  busy,
  close,
  create,
}: {
  request: { mode: "create" | "createHere"; directory?: string };
  busy: boolean;
  close(): void;
  create(directory: string, name: string): void;
}) {
  const [name, setName] = useState("帳票プロジェクト");
  async function submit() {
    const directory = request.directory ?? (await api().chooseWorkspace("create"));
    if (directory) create(directory, name.trim());
  }
  return (
    <Modal
      title={request.mode === "create" ? "新しいワークスペースを作成" : "ワークスペースではありません"}
      close={close}
    >
      {request.mode === "createHere" && (
        <div className="privacy">
          <AlertTriangle />
          選択したフォルダーにワークスペース情報がありません。既存ファイルを残したまま、ここに新規作成しますか？
        </div>
      )}
      {request.directory && (
        <p>
          <small>{request.directory}</small>
        </p>
      )}
      <label className="formLabel">
        ワークスペース名
        <input
          aria-label="ワークスペース名"
          value={name}
          maxLength={120}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <div className="modalActions">
        <button onClick={close}>キャンセル</button>
        <button className="primary" disabled={busy || !name.trim()} onClick={submit}>
          <FolderOpen />
          {request.mode === "create" ? "保存先を選んで作成" : "このフォルダーに作成"}
        </button>
      </div>
    </Modal>
  );
}

function TableDialog({
  document,
  close,
  done,
}: {
  document: DocumentSummary;
  close(): void;
  done(text: string): void;
}) {
  const [name, setName] = useState("明細表");
  const [key, setKey] = useState("items");
  const [page, setPage] = useState(0);
  const [top, setTop] = useState(0.31);
  const [height, setHeight] = useState(0.12);
  const [columns, setColumns] = useState([
    { key: "item", label: "項目", x: 0.065, w: 0.344 },
    { key: "quantity", label: "数量", x: 0.409, w: 0.107 },
    { key: "unit_price", label: "単価", x: 0.516, w: 0.129 },
    { key: "amount", label: "金額", x: 0.645, w: 0.155 },
  ]);
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    try {
      const table = await api().processTable({
        documentId: document.id,
        page,
        tableKey: key,
        name,
        lang: "jpn+eng",
        columns: columns.map((column) => ({
          key: column.key,
          label: column.label,
          bbox: { x: column.x, y: top, w: column.w, h: height },
        })),
      });
      done(`${table.name}: ${table.rows.length}行を保存しました`);
    } catch (error) {
      done(error instanceof Error ? error.message : "表抽出に失敗しました");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="固定列表テンプレート" close={close}>
      <div className="formGrid">
        <label>
          表キー
          <input value={key} onChange={(e) => setKey(e.target.value)} />
        </label>
        <label>
          表示名
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          ページ（0始まり）
          <input type="number" min="0" value={page} onChange={(e) => setPage(Number(e.target.value))} />
        </label>
        <label>
          表の上端 y
          <input
            aria-label="表の上端 y"
            type="number"
            min="0"
            max="1"
            step=".01"
            value={top}
            onChange={(e) => setTop(Number(e.target.value))}
          />
        </label>
        <label>
          表の高さ
          <input
            aria-label="表の高さ"
            type="number"
            min=".01"
            max="1"
            step=".01"
            value={height}
            onChange={(e) => setHeight(Number(e.target.value))}
          />
        </label>
      </div>
      <p>単一段見出し・固定列・可変行。表の縦領域と、列ごとのx/幅を正規化座標で指定します。</p>
      {columns.map((column, index) => (
        <div className="columnEditor" key={index}>
          <input
            aria-label="列キー"
            value={column.key}
            onChange={(e) =>
              setColumns(columns.map((item, i) => (i === index ? { ...item, key: e.target.value } : item)))
            }
          />
          <input
            aria-label="列名"
            value={column.label}
            onChange={(e) =>
              setColumns(columns.map((item, i) => (i === index ? { ...item, label: e.target.value } : item)))
            }
          />
          <input
            aria-label="x"
            type="number"
            min="0"
            max="1"
            step=".01"
            value={column.x}
            onChange={(e) =>
              setColumns(
                columns.map((item, i) => (i === index ? { ...item, x: Number(e.target.value) } : item)),
              )
            }
          />
          <input
            aria-label="幅"
            type="number"
            min=".01"
            max="1"
            step=".01"
            value={column.w}
            onChange={(e) =>
              setColumns(
                columns.map((item, i) => (i === index ? { ...item, w: Number(e.target.value) } : item)),
              )
            }
          />
        </div>
      ))}
      <button
        onClick={() =>
          setColumns([
            ...columns,
            { key: `column_${columns.length + 1}`, label: `列${columns.length + 1}`, x: 0, w: 0.2 },
          ])
        }
      >
        列を追加
      </button>
      <div className="modalActions">
        <button onClick={close}>キャンセル</button>
        <button className="primary" disabled={busy} onClick={run}>
          {busy ? <Loader2 className="spin" /> : <Table2 />}抽出・保存
        </button>
      </div>
    </Modal>
  );
}

function CloudDialog({
  document,
  page,
  close,
  done,
}: {
  page: number;
  document: DocumentSummary;
  close(): void;
  done(text: string): void;
}) {
  const [primary, setPrimary] = useState<AiProvider>("openai");
  const [fallbackEnabled, setFallbackEnabled] = useState(false);
  const [fallback, setFallback] = useState<AiProvider>("gemini");
  const [consent, setConsent] = useState(false);
  const [key, setKey] = useState("cloud_field");
  const [label, setLabel] = useState("生成AI抽出");
  const [prompt, setPrompt] = useState("画像内の値だけを正確に抽出してください。");
  const [crop, setCrop] = useState({ x: 0.1, y: 0.1, w: 0.8, h: 0.2 });
  const [busy, setBusy] = useState(false);
  async function run() {
    if (!consent || busy) return;
    setBusy(true);
    try {
      const result = await api().cloudExtract({
        documentId: document.id,
        page,
        key,
        label,
        crop,
        prompt,
        consent: true,
        primary: { provider: primary, model: providerModels[primary] },
        fallback: {
          enabled: fallbackEnabled,
          provider: fallbackEnabled ? fallback : undefined,
          model: fallbackEnabled ? providerModels[fallback] : undefined,
        },
        timeoutMs: 60000,
      });
      done(`${result.attempts.at(-1)?.provider}で抽出し、履歴を保存しました`);
    } catch (error) {
      done(error instanceof Error ? error.message : "生成AI抽出に失敗しました");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="切り抜きを生成AIへ送信" close={close}>
      <div className="formGrid">
        <label>
          項目キー
          <input value={key} onChange={(e) => setKey(e.target.value)} />
        </label>
        <label>
          表示名
          <input value={label} onChange={(e) => setLabel(e.target.value)} />
        </label>
        <label>
          Primary
          <select
            value={primary}
            onChange={(e) => {
              setConsent(false);
              if (fallback === e.target.value) setFallback(primary);
              setPrimary(e.target.value as AiProvider);
            }}
          >
            {Object.keys(providerModels).map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="cropGrid">
        {(["x", "y", "w", "h"] as const).map((part) => (
          <label key={part}>
            {part}
            <input
              type="number"
              min="0"
              max="1"
              step=".01"
              value={crop[part]}
              onChange={(e) => {
                setConsent(false);
                setCrop({ ...crop, [part]: Number(e.target.value) });
              }}
            />
          </label>
        ))}
      </div>
      <label>
        指示
        <textarea
          value={prompt}
          onChange={(e) => {
            setConsent(false);
            setPrompt(e.target.value);
          }}
        />
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={fallbackEnabled}
          onChange={(e) => {
            setConsent(false);
            setFallbackEnabled(e.target.checked);
          }}
        />
        失敗した場合に別の送信先を使う
      </label>
      {fallbackEnabled && (
        <select
          value={fallback}
          onChange={(e) => {
            setConsent(false);
            setFallback(e.target.value as AiProvider);
          }}
        >
          {Object.keys(providerModels)
            .filter((item) => item !== primary)
            .map((item) => (
              <option key={item}>{item}</option>
            ))}
        </select>
      )}
      <div className="privacy">
        <Cloud />
        <span>
          送信先　{primary}/{providerModels[primary]}
          {fallbackEnabled && (
            <>
              <br />
              失敗時の送信先　{fallback}/{providerModels[fallback]}
            </>
          )}
          <br />
          {document.originalName} ・ {page + 1}ページ目 ・ 切り抜き [{crop.x}, {crop.y}, {crop.w}, {crop.h}]
          と指示文を送信します。
        </span>
      </div>
      <label className="check">
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
        上記の送信先と送信内容に同意します
      </label>
      <div className="modalActions">
        <button onClick={close}>キャンセル</button>
        <button className="primary" disabled={!consent || busy} onClick={run}>
          {busy ? <Loader2 className="spin" /> : <Cloud />}同意して抽出
        </button>
      </div>
    </Modal>
  );
}

function SettingsDialog({ close, done }: { close(): void; done(text: string): void }) {
  const [provider, setProvider] = useState<AiProvider>("openai");
  const [key, setKey] = useState("");
  async function save() {
    try {
      await api().setSecret({ provider, apiKey: key });
      done(`${provider}キーをOSキーチェーンへ保存しました`);
      close();
    } catch (error) {
      done(error instanceof Error ? error.message : "保存に失敗しました");
    }
  }
  return (
    <Modal title="生成AI BYOK設定" close={close}>
      <label className="formLabel">
        プロバイダー
        <select value={provider} onChange={(e) => setProvider(e.target.value as AiProvider)}>
          {Object.keys(providerModels).map((item) => (
            <option key={item}>
              {item} · {providerModels[item as AiProvider]}
            </option>
          ))}
        </select>
      </label>
      <label className="formLabel">
        APIキー
        <div className="keyInput">
          <KeyRound />
          <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} />
        </div>
      </label>
      <div className="privacy">
        <CheckCircle2 />
        キーはsafeStorageで暗号化し、DB・ログには保存しません。
      </div>
      <div className="modalActions">
        <button onClick={close}>キャンセル</button>
        <button className="primary" disabled={!key} onClick={save}>
          保存
        </button>
      </div>
    </Modal>
  );
}

function AggregateExportDialog({ close, done }: { close(): void; done(text: string): void }) {
  const [errorText, setErrorText] = useState("");
  const [mode, setMode] = useState<ExportMode>("metadata");
  const [source, setSource] = useState<"metadata" | "table" | "combined">("combined");
  const [name, setName] = useState("集計定義");
  const [available, setAvailable] = useState<string[]>([]);
  const [tableKeys, setTableKeys] = useState<string[]>([]);
  const [selectedTables, setSelectedTables] = useState<string[]>([]);
  const [groupBy, setGroupBy] = useState("");
  const [filterColumn, setFilterColumn] = useState("");
  const [filterOp, setFilterOp] = useState<
    "eq" | "ne" | "contains" | "gt" | "gte" | "lt" | "lte" | "empty" | "notEmpty"
  >("eq");
  const [filterValue, setFilterValue] = useState("");
  const [fn, setFn] = useState<"count" | "countDistinct" | "sum" | "avg" | "min" | "max">("count");
  const [aggColumn, setAggColumn] = useState("");
  const [alias, setAlias] = useState("count");
  const [left, setLeft] = useState("");
  const [op, setOp] = useState<"+" | "-" | "*" | "/">("+");
  const [right, setRight] = useState("");
  const [derivedAlias, setDerivedAlias] = useState("");
  const [order, setOrder] = useState("");
  const [direction, setDirection] = useState<"asc" | "desc">("asc");
  const [preview, setPreview] = useState<{
    columns: string[];
    rows: Array<Record<string, unknown>>;
    total: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const definition = useMemo<AggregateDefinition>(
    () => ({
      name,
      source,
      tableKeys: selectedTables,
      columns: [],
      groupBy: groupBy ? [groupBy] : [],
      filters: filterColumn
        ? [
            {
              column: filterColumn,
              op: filterOp,
              value: filterOp === "empty" || filterOp === "notEmpty" ? undefined : filterValue,
            },
          ]
        : [],
      aggregates: [{ fn, column: fn === "count" ? undefined : aggColumn || undefined, alias }],
      computed:
        derivedAlias && left && right
          ? [{ alias: derivedAlias, expression: { kind: "binary", op, left, right } }]
          : [],
      orderBy: order ? [{ column: order, direction }] : [],
    }),
    [
      name,
      source,
      selectedTables,
      groupBy,
      filterColumn,
      filterOp,
      filterValue,
      fn,
      aggColumn,
      alias,
      derivedAlias,
      left,
      right,
      op,
      order,
      direction,
    ],
  );
  useEffect(() => {
    api()
      .previewExport({ mode: source })
      .then((result) => {
        setAvailable(result.columns);
        setTableKeys(result.tableKeys);
      })
      .catch(() => undefined);
  }, [source]);
  async function showPreview() {
    setBusy(true);
    setErrorText("");
    try {
      const result = await api().previewExport({
        mode,
        definition: mode === "aggregate" ? definition : undefined,
      });
      setPreview(result);
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : "プレビューに失敗しました");
    } finally {
      setBusy(false);
    }
  }
  async function exportCsv() {
    setBusy(true);
    setErrorText("");
    try {
      const destination = await api().chooseExportPath(`${mode}-export.csv`);
      if (!destination) return;
      const result = await api().exportCsv({
        mode,
        destination,
        definition: mode === "aggregate" ? definition : undefined,
      });
      done(`${result.rows}行を出力しました`);
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : "出力に失敗しました");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="CSV出力・ビジュアル集計" close={close}>
      <div className="exportModes">
        {(["metadata", "table", "combined", "aggregate"] as ExportMode[]).map((item) => (
          <button className={mode === item ? "active" : ""} onClick={() => setMode(item)} key={item}>
            <strong>{item}</strong>
          </button>
        ))}
      </div>
      {mode === "aggregate" && (
        <div className="builder">
          <label>
            定義名
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            source
            <select value={source} onChange={(e) => setSource(e.target.value as typeof source)}>
              <option>metadata</option>
              <option>table</option>
              <option>combined</option>
            </select>
          </label>
          {source !== "metadata" && (
            <fieldset>
              <legend>対象表</legend>
              {tableKeys.map((item) => (
                <label className="check" key={item}>
                  <input
                    type="checkbox"
                    checked={selectedTables.includes(item)}
                    onChange={(e) =>
                      setSelectedTables(
                        e.target.checked
                          ? [...selectedTables, item]
                          : selectedTables.filter((key) => key !== item),
                      )
                    }
                  />
                  {item}
                </label>
              ))}
            </fieldset>
          )}
          <label>
            groupBy
            <select value={groupBy} onChange={(e) => setGroupBy(e.target.value)}>
              <option value="">なし</option>
              {available.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </label>
          <div className="builderRow">
            <select value={filterColumn} onChange={(e) => setFilterColumn(e.target.value)}>
              <option value="">filterなし</option>
              {available.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
            <select value={filterOp} onChange={(e) => setFilterOp(e.target.value as typeof filterOp)}>
              {["eq", "ne", "contains", "gt", "gte", "lt", "lte", "empty", "notEmpty"].map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
            <input value={filterValue} onChange={(e) => setFilterValue(e.target.value)} placeholder="値" />
          </div>
          <div className="builderRow">
            <select value={fn} onChange={(e) => setFn(e.target.value as typeof fn)}>
              {["count", "countDistinct", "sum", "avg", "min", "max"].map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
            <select value={aggColumn} onChange={(e) => setAggColumn(e.target.value)}>
              <option value="">列</option>
              {available.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
            <input value={alias} onChange={(e) => setAlias(e.target.value)} placeholder="alias" />
          </div>
          <div className="builderRow">
            <input
              value={derivedAlias}
              onChange={(e) => setDerivedAlias(e.target.value)}
              placeholder="計算列alias"
            />
            <input value={left} onChange={(e) => setLeft(e.target.value)} placeholder="左列/集計" />
            <select value={op} onChange={(e) => setOp(e.target.value as typeof op)}>
              {["+", "-", "*", "/"].map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
            <input value={right} onChange={(e) => setRight(e.target.value)} placeholder="右列/集計" />
          </div>
          <div className="builderRow">
            <input value={order} onChange={(e) => setOrder(e.target.value)} placeholder="orderBy" />
            <select value={direction} onChange={(e) => setDirection(e.target.value as typeof direction)}>
              <option>asc</option>
              <option>desc</option>
            </select>
          </div>
        </div>
      )}
      {errorText && (
        <p role="alert" className="notice error">
          {errorText}
        </p>
      )}
      <button onClick={showPreview} disabled={busy}>
        プレビュー
      </button>
      {preview && (
        <div className="previewTable">
          <small>{preview.total}行（先頭10行）</small>
          <table>
            <thead>
              <tr>
                {preview.columns.map((column) => (
                  <th key={column}>{column}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {preview.rows.slice(0, 10).map((row, index) => (
                <tr key={index}>
                  {preview.columns.map((column) => (
                    <td key={column}>{String(row[column] ?? "")}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="modalActions">
        <button onClick={close}>キャンセル</button>
        <button className="primary" onClick={exportCsv} disabled={busy}>
          <Download />
          出力
        </button>
      </div>
    </Modal>
  );
}
function Modal({ title, close, children }: { title: string; close(): void; children: React.ReactNode }) {
  return (
    <div className="modalBackdrop">
      <div className="modal" role="dialog" aria-label={title} aria-modal="true">
        <h2>{title}</h2>
        {children}
        <button className="modalClose" aria-label="閉じる" onClick={close}>
          ×
        </button>
      </div>
    </div>
  );
}
