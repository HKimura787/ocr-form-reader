import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { Check, Download, FileUp, Layers, Plus, Save, ScanText, Sparkles, Trash2 } from "lucide-react";
import "./styles.css";

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "/api";

type BBox = { x: number; y: number; w: number; h: number };
type Project = { id: number; name: string; description: string; created_at: string };
type Region = {
  id: number;
  page_offset: number;
  key: string;
  label: string;
  bbox_norm: BBox;
  field_type: string;
  ocr_engine: string;
  validation_rule: string;
};
type PageTemplate = { id: number; page_offset: number; regions: Region[] };
type Template = {
  id: number;
  project_id: number;
  name: string;
  reference_file: string | null;
  reference_pages: number;
  pages_per_response: number;
  page_templates: PageTemplate[];
};
type DocumentItem = { id: number; filename: string; total_pages: number; status: string; warning: string };
type FieldValue = {
  id: number;
  region_id: number;
  key: string;
  label: string;
  bbox_norm: BBox;
  page_number: number;
  raw_value: string;
  value: string;
  confidence: number;
  engine: string;
  status: string;
};
type ResponseItem = { id: number; index: number; start_page: number; page_count: number; status: string; fields: FieldValue[] };
type RegionPreset = {
  key: string;
  label: string;
  bbox_norm: BBox;
  field_type?: string;
  ocr_engine?: string;
};
type ResizeHandle = "n" | "e" | "s" | "w" | "ne" | "nw" | "se" | "sw";
type RegionInteraction = {
  id: number;
  mode: "move" | "resize";
  handle?: ResizeHandle;
  startX: number;
  startY: number;
  bbox: BBox;
};

const WRITTEN_SURVEY_PRESET: RegionPreset[] = [
  { key: "date", label: "記入日付", bbox_norm: { x: 0.23, y: 0.36, w: 0.34, h: 0.035 }, field_type: "date", ocr_engine: "gemini" },
  { key: "business_name", label: "業者名", bbox_norm: { x: 0.63, y: 0.36, w: 0.28, h: 0.035 }, ocr_engine: "gemini" },
  { key: "area", label: "現場・地域", bbox_norm: { x: 0.24, y: 0.40, w: 0.38, h: 0.045 }, ocr_engine: "gemini" },
  { key: "hearing", label: "聞取り", bbox_norm: { x: 0.75, y: 0.40, w: 0.16, h: 0.045 }, ocr_engine: "gemini" },
  { key: "rating", label: "評価", bbox_norm: { x: 0.24, y: 0.445, w: 0.67, h: 0.04 }, field_type: "choice", ocr_engine: "gemini" },
  { key: "request_type", label: "依頼内容", bbox_norm: { x: 0.24, y: 0.49, w: 0.67, h: 0.04 }, field_type: "choice", ocr_engine: "gemini" },
  { key: "comment", label: "感想", bbox_norm: { x: 0.24, y: 0.53, w: 0.67, h: 0.14 }, ocr_engine: "gemini" },
  { key: "provider_name", label: "氏名", bbox_norm: { x: 0.24, y: 0.73, w: 0.67, h: 0.05 }, ocr_engine: "gemini" },
  { key: "age", label: "年代", bbox_norm: { x: 0.24, y: 0.785, w: 0.67, h: 0.04 }, field_type: "choice", ocr_engine: "gemini" },
  { key: "phone", label: "電話番号", bbox_norm: { x: 0.24, y: 0.83, w: 0.30, h: 0.04 }, ocr_engine: "gemini" },
  { key: "gender", label: "性別", bbox_norm: { x: 0.63, y: 0.83, w: 0.28, h: 0.04 }, field_type: "choice", ocr_engine: "gemini" },
  { key: "address", label: "住所", bbox_norm: { x: 0.24, y: 0.875, w: 0.67, h: 0.045 }, ocr_engine: "gemini" },
];

const CHOICE_SURVEY_PRESET: RegionPreset[] = [
  ...Array.from({ length: 8 }, (_, index) => ({
    key: `q${index + 1}`,
    label: `設問${index + 1}`,
    bbox_norm: { x: 0.08, y: 0.115 + index * 0.051, w: 0.84, h: 0.042 },
    field_type: "choice",
    ocr_engine: "gemini",
  })),
  { key: "free_message", label: "熱いメッセージ", bbox_norm: { x: 0.08, y: 0.58, w: 0.84, h: 0.23 }, ocr_engine: "gemini" },
];

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, init);
  if (!response.ok) {
    const text = await response.text();
    throw new Error(text || response.statusText);
  }
  return response.json() as Promise<T>;
}

function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<number | null>(null);
  const [template, setTemplate] = useState<Template | null>(null);
  const [documentItem, setDocumentItem] = useState<DocumentItem | null>(null);
  const [responses, setResponses] = useState<ResponseItem[]>([]);
  const [offset, setOffset] = useState(0);
  const [responseIndex, setResponseIndex] = useState(0);
  const [message, setMessage] = useState("準備完了");

  const selectedProject = projects.find((project) => project.id === projectId) ?? null;

  async function refreshProjects() {
    const data = await request<Project[]>("/projects");
    setProjects(data);
    if (!projectId && data.length > 0) setProjectId(data[0].id);
  }

  async function refreshTemplate(id = projectId) {
    if (!id) return;
    const data = await request<Template>(`/projects/${id}/template`);
    setTemplate(data);
    setOffset(Math.min(offset, Math.max(data.pages_per_response - 1, 0)));
  }

  async function refreshResponses(doc = documentItem) {
    if (!doc) return;
    setResponses(await request<ResponseItem[]>(`/documents/${doc.id}/responses`));
  }

  useEffect(() => {
    refreshProjects().catch((error) => setMessage(error.message));
  }, []);

  useEffect(() => {
    refreshTemplate().catch((error) => setMessage(error.message));
  }, [projectId]);

  const currentPageTemplate = useMemo(
    () => template?.page_templates.find((page) => page.page_offset === offset),
    [template, offset],
  );
  const currentResponse = responses[responseIndex] ?? null;
  const currentPage = currentResponse ? currentResponse.start_page + offset : 0;
  const pageFields = currentResponse?.fields.filter((field) => field.page_number === currentPage) ?? [];

  async function createProject() {
    const name = `帳票プロジェクト ${projects.length + 1}`;
    const project = await request<Project>("/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, description: "OCR帳票読み取りMVP" }),
    });
    await refreshProjects();
    setProjectId(project.id);
    setMessage("プロジェクトを作成しました");
    return project;
  }

  async function ensureProject() {
    if (projectId) return projectId;
    if (projects.length > 0) {
      setProjectId(projects[0].id);
      return projects[0].id;
    }
    const project = await createProject();
    return project.id;
  }

  async function updatePagesPerResponse(value: number) {
    if (!template || !projectId) return;
    const updated = await request<Template>(`/projects/${projectId}/template`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: template.name, pages_per_response: value }),
    });
    setTemplate(updated);
    setOffset(0);
  }

  async function uploadReference(file: File) {
    const activeProjectId = await ensureProject();
    setMessage(`${file.name} を雛形としてアップロード中...`);
    const form = new FormData();
    form.append("file", file);
    setTemplate(await request<Template>(`/projects/${activeProjectId}/template/reference`, { method: "POST", body: form }));
    setMessage(`${file.name} を雛形としてアップロードしました`);
  }

  async function uploadDocument(file: File) {
    const activeProjectId = await ensureProject();
    setMessage(`${file.name} を対象としてアップロード中...`);
    const form = new FormData();
    form.append("file", file);
    const doc = await request<DocumentItem>(`/projects/${activeProjectId}/documents`, { method: "POST", body: form });
    setDocumentItem(doc);
    setResponses([]);
    setResponseIndex(0);
    setMessage(`${doc.filename} をアップロードしました`);
  }

  async function handleFileUpload(event: React.ChangeEvent<HTMLInputElement>, upload: (file: File) => Promise<void>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      await upload(file);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "アップロードに失敗しました");
    }
  }

  async function addRegion() {
    if (!template) return;
    const count = currentPageTemplate?.regions.length ?? 0;
    await request<Region>(`/templates/${template.id}/regions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        page_offset: offset,
        key: `field_${offset + 1}_${count + 1}`,
        label: `項目 ${offset + 1}-${count + 1}`,
        bbox_norm: { x: 0.12, y: 0.14 + count * 0.12, w: 0.34, h: 0.08 },
        field_type: "text",
        ocr_engine: "auto",
        validation_rule: "",
      }),
    });
    await refreshTemplate();
  }

  async function addPresetRegions(preset: RegionPreset[], label: string) {
    if (!template) return;
    setMessage(`${label}の領域を作成中...`);
    const existingKeys = new Set(currentPageTemplate?.regions.map((region) => region.key) ?? []);
    for (const region of preset) {
      const key = existingKeys.has(region.key) ? `${region.key}_${Date.now()}` : region.key;
      existingKeys.add(key);
      await request<Region>(`/templates/${template.id}/regions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          page_offset: offset,
          key,
          label: region.label,
          bbox_norm: region.bbox_norm,
          field_type: region.field_type ?? "text",
          ocr_engine: region.ocr_engine ?? "auto",
          validation_rule: "",
        }),
      });
    }
    await refreshTemplate();
    setMessage(`${label}の領域を追加しました`);
  }

  async function deleteRegion(region: Region) {
    if (!template) return;
    await fetch(`${API_BASE}/templates/${template.id}/regions/${region.id}`, { method: "DELETE" });
    await refreshTemplate();
  }

  async function updateRegion(region: Region, patch: Partial<Region> & { bbox_norm?: BBox }) {
    if (!template) return;
    const next = { ...region, ...patch, bbox_norm: patch.bbox_norm ?? region.bbox_norm };
    await request<Region>(`/templates/${template.id}/regions/${region.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        key: next.key,
        label: next.label,
        bbox_norm: next.bbox_norm,
        field_type: next.field_type,
        ocr_engine: next.ocr_engine,
        validation_rule: next.validation_rule,
      }),
    });
    await refreshTemplate();
  }

  async function processCurrentDocument() {
    if (!documentItem) return;
    const result = await request<{ status: string; warning: string; responses_created: number }>(
      `/documents/${documentItem.id}/process`,
      { method: "POST" },
    );
    const status = await request<DocumentItem>(`/documents/${documentItem.id}/status`);
    setDocumentItem(status);
    await refreshResponses(status);
    setMessage(result.warning || `${result.responses_created} 件のレスポンスを作成しました`);
  }

  async function updateField(field: FieldValue, value: string, status = "corrected") {
    await request(`/fields/${field.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ value, status }),
    });
    await refreshResponses();
  }

  async function exportCsv() {
    if (!projectId) return;
    const response = await fetch(`${API_BASE}/projects/${projectId}/export?format=csv`);
    if (!response.ok) {
      setMessage(await response.text());
      return;
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `project-${projectId}-export.csv`;
    link.click();
    URL.revokeObjectURL(url);
    setMessage("CSVをエクスポートしました");
  }

  return (
    <main className="app">
      <aside className="sidebar">
        <div className="brand">
          <ScanText size={22} />
          <div>
            <strong>OCR Form Reader</strong>
            <span>帳票検証ワークベンチ</span>
          </div>
        </div>
        <button className="primary" onClick={createProject}>
          <Plus size={16} /> 新規
        </button>
        <div className="projectList">
          {projects.map((project) => (
            <button
              key={project.id}
              className={project.id === projectId ? "active" : ""}
              onClick={() => setProjectId(project.id)}
            >
              {project.name}
            </button>
          ))}
        </div>
      </aside>

      <section className="workspace">
        <header className="topbar">
          <div>
            <h1>{selectedProject?.name ?? "プロジェクト未選択"}</h1>
            <p>{message}</p>
          </div>
          <button onClick={exportCsv} disabled={!projectId}>
            <Download size={16} /> CSV
          </button>
        </header>

        <section className="grid">
          <Panel title="テンプレート">
            <div className="toolbar">
              <label className="fileButton">
                <FileUp size={16} /> 雛形
                <input type="file" accept=".pdf,.png,.jpg,.jpeg,image/png,image/jpeg,application/pdf" onChange={(event) => handleFileUpload(event, uploadReference)} />
              </label>
              <label>
                pages
                <input
                  className="numberInput"
                  type="number"
                  min={1}
                  value={template?.pages_per_response ?? 1}
                  onChange={(event) => updatePagesPerResponse(Number(event.target.value))}
                />
              </label>
              <button onClick={addRegion} disabled={!template}>
                <Plus size={16} /> 領域
              </button>
              <button onClick={() => addPresetRegions(WRITTEN_SURVEY_PRESET, "記述式アンケート")} disabled={!template}>
                <Sparkles size={16} /> 記述式
              </button>
              <button onClick={() => addPresetRegions(CHOICE_SURVEY_PRESET, "選択式アンケート")} disabled={!template}>
                <Sparkles size={16} /> 選択式
              </button>
            </div>
            <OffsetTabs count={template?.pages_per_response ?? 1} offset={offset} setOffset={setOffset} />
            <PageCanvas
              imageUrl={template?.reference_file ? `${API_BASE}/templates/${template.id}/reference/pages/${offset}/image` : ""}
              regions={currentPageTemplate?.regions ?? []}
              fields={[]}
              onRegionChange={updateRegion}
            />
            <RegionList regions={currentPageTemplate?.regions ?? []} onDelete={deleteRegion} onUpdate={updateRegion} />
          </Panel>

          <Panel title="読み取り・検証">
            <div className="toolbar">
              <label className="fileButton">
                <FileUp size={16} /> 対象
                <input type="file" accept=".pdf,.png,.jpg,.jpeg,image/png,image/jpeg,application/pdf" onChange={(event) => handleFileUpload(event, uploadDocument)} />
              </label>
              <button onClick={processCurrentDocument} disabled={!documentItem || !template}>
                <Layers size={16} /> 処理
              </button>
              <select value={responseIndex} onChange={(event) => setResponseIndex(Number(event.target.value))}>
                {responses.map((response, index) => (
                  <option key={response.id} value={index}>
                    回答 {response.index + 1}
                  </option>
                ))}
              </select>
            </div>
            {documentItem?.warning && <div className="warning">{documentItem.warning}</div>}
            <OffsetTabs count={template?.pages_per_response ?? 1} offset={offset} setOffset={setOffset} />
            <PageCanvas
              imageUrl={documentItem ? `${API_BASE}/documents/${documentItem.id}/pages/${currentPage}/image` : ""}
              regions={[]}
              fields={pageFields}
            />
            <FieldPanel fields={currentResponse?.fields ?? []} onUpdate={updateField} />
          </Panel>
        </section>
      </section>
    </main>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="panel">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

function OffsetTabs({ count, offset, setOffset }: { count: number; offset: number; setOffset: (value: number) => void }) {
  return (
    <div className="tabs">
      {Array.from({ length: count }, (_, index) => (
        <button key={index} className={offset === index ? "selected" : ""} onClick={() => setOffset(index)}>
          {index + 1}
        </button>
      ))}
    </div>
  );
}

function PageCanvas({
  imageUrl,
  regions,
  fields,
  onRegionChange,
}: {
  imageUrl: string;
  regions: Region[];
  fields: FieldValue[];
  onRegionChange?: (region: Region, patch: Partial<Region> & { bbox_norm?: BBox }) => void;
}) {
  const [interaction, setInteraction] = useState<RegionInteraction | null>(null);
  const [draftBoxes, setDraftBoxes] = useState<Record<number, BBox>>({});

  function beginDrag(event: React.PointerEvent<HTMLDivElement>, region: Region) {
    if (!onRegionChange) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setInteraction({ id: region.id, mode: "move", startX: event.clientX, startY: event.clientY, bbox: region.bbox_norm });
  }

  function beginResize(event: React.PointerEvent<HTMLSpanElement>, region: Region, handle: ResizeHandle) {
    if (!onRegionChange) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    setInteraction({ id: region.id, mode: "resize", handle, startX: event.clientX, startY: event.clientY, bbox: region.bbox_norm });
  }

  function nextBBox(event: React.PointerEvent<HTMLElement>, current: RegionInteraction): BBox | null {
    const parent = (event.currentTarget.closest(".canvas") as HTMLElement | null)?.getBoundingClientRect();
    if (!parent) return null;
    const dx = (event.clientX - current.startX) / parent.width;
    const dy = (event.clientY - current.startY) / parent.height;
    if (current.mode === "move") {
      return {
        ...current.bbox,
        x: clamp(current.bbox.x + dx, 0, 1 - current.bbox.w),
        y: clamp(current.bbox.y + dy, 0, 1 - current.bbox.h),
      };
    }

    const minSize = 0.025;
    let { x, y, w, h } = current.bbox;
    const handle = current.handle ?? "se";
    if (handle.includes("e")) w = clamp(current.bbox.w + dx, minSize, 1 - x);
    if (handle.includes("s")) h = clamp(current.bbox.h + dy, minSize, 1 - y);
    if (handle.includes("w")) {
      const right = current.bbox.x + current.bbox.w;
      x = clamp(current.bbox.x + dx, 0, right - minSize);
      w = right - x;
    }
    if (handle.includes("n")) {
      const bottom = current.bbox.y + current.bbox.h;
      y = clamp(current.bbox.y + dy, 0, bottom - minSize);
      h = bottom - y;
    }
    return { x, y, w, h };
  }

  function movePointer(event: React.PointerEvent<HTMLElement>, region: Region) {
    if (!interaction || interaction.id !== region.id || !onRegionChange) return;
    const bbox = nextBBox(event, interaction);
    if (!bbox) return;
    setDraftBoxes((draft) => ({ ...draft, [region.id]: bbox }));
  }

  function endPointer(event: React.PointerEvent<HTMLElement>, region: Region) {
    if (!interaction || interaction.id !== region.id || !onRegionChange) return;
    const bbox = nextBBox(event, interaction);
    setInteraction(null);
    setDraftBoxes((draft) => {
      const next = { ...draft };
      delete next[region.id];
      return next;
    });
    if (!bbox) return;
    onRegionChange(region, { bbox_norm: bbox });
  }

  return (
    <div className="canvas">
      {imageUrl ? <img src={imageUrl} alt="" /> : <div className="empty">PDF/画像をアップロード</div>}
      {regions.map((region) => (
        <div
          key={region.id}
          className="regionBox editable"
          style={boxStyle(draftBoxes[region.id] ?? region.bbox_norm)}
          onPointerDown={(event) => beginDrag(event, region)}
          onPointerMove={(event) => movePointer(event, region)}
          onPointerUp={(event) => endPointer(event, region)}
          data-region-key={region.key}
        >
          {region.label}
          {(["nw", "n", "ne", "e", "se", "s", "sw", "w"] as ResizeHandle[]).map((handle) => (
            <span
              key={handle}
              className={`resizeHandle ${handle}`}
              onPointerDown={(event) => beginResize(event, region, handle)}
              onPointerMove={(event) => movePointer(event, region)}
              onPointerUp={(event) => endPointer(event, region)}
            />
          ))}
        </div>
      ))}
      {fields.map((field) => (
        <div key={field.id} className={`fieldBox ${field.status}`} style={boxStyle(field.bbox_norm)}>
          <strong>{field.label}</strong>
          <span>{field.value || "未読取"}</span>
        </div>
      ))}
    </div>
  );
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function boxStyle(bbox: BBox): React.CSSProperties {
  return {
    left: `${bbox.x * 100}%`,
    top: `${bbox.y * 100}%`,
    width: `${bbox.w * 100}%`,
    height: `${bbox.h * 100}%`,
  };
}

function RegionList({
  regions,
  onDelete,
  onUpdate,
}: {
  regions: Region[];
  onDelete: (region: Region) => void;
  onUpdate: (region: Region, patch: Partial<Region> & { bbox_norm?: BBox }) => void;
}) {
  return (
    <div className="list">
      {regions.map((region) => (
        <div key={region.id} className="regionEditor">
          <div className="regionFields">
            <label>
              <span>表示名</span>
              <input defaultValue={region.label} onBlur={(event) => onUpdate(region, { label: event.target.value })} />
            </label>
            <label>
              <span>キー</span>
              <input defaultValue={region.key} onBlur={(event) => onUpdate(region, { key: event.target.value })} />
            </label>
            <label>
              <span>型</span>
              <select defaultValue={region.field_type} onChange={(event) => onUpdate(region, { field_type: event.target.value })}>
                <option value="text">text</option>
                <option value="number">number</option>
                <option value="date">date</option>
                <option value="boolean">boolean</option>
                <option value="choice">choice</option>
              </select>
            </label>
            <label>
              <span>OCR</span>
              <select defaultValue={region.ocr_engine} onChange={(event) => onUpdate(region, { ocr_engine: event.target.value })}>
                <option value="auto">auto</option>
                <option value="native">native</option>
                <option value="tesseract">tesseract</option>
                <option value="openai">OpenAI</option>
                <option value="gemini">Gemini</option>
              </select>
            </label>
          </div>
          <button className="icon" onClick={() => onDelete(region)} title="削除">
            <Trash2 size={16} />
          </button>
        </div>
      ))}
    </div>
  );
}

function FieldPanel({ fields, onUpdate }: { fields: FieldValue[]; onUpdate: (field: FieldValue, value: string, status?: string) => void }) {
  return (
    <div className="list fields">
      {fields.map((field) => (
        <div key={field.id} className="fieldRow">
          <label>
            <span>{field.label}</span>
            <input defaultValue={field.value} onBlur={(event) => onUpdate(field, event.target.value)} />
          </label>
          <span className={`badge ${field.status}`}>{field.status}</span>
          <span className="confidence">{Math.round(field.confidence * 100)}%</span>
          <button className="icon" onClick={() => onUpdate(field, field.value, "confirmed")} title="確定">
            <Check size={16} />
          </button>
        </div>
      ))}
      {fields.length > 0 && (
        <button className="primary compact" onClick={() => fields.forEach((field) => onUpdate(field, field.value, "confirmed"))}>
          <Save size={16} /> 全確定
        </button>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
