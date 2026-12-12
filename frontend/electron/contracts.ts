import { z } from "zod";

export const bboxSchema = z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().positive().max(1), h: z.number().positive().max(1) });
export const exportModeSchema = z.enum(["metadata", "table", "combined", "aggregate"]);
export const providerSchema = z.enum(["openai", "gemini", "claude"]);
export type ExportMode = z.infer<typeof exportModeSchema>;
export type AiProvider = z.infer<typeof providerSchema>;

export const workspaceCreateSchema = z.object({ name: z.string().trim().min(1).max(120), directory: z.string().min(1) });
export const workspaceOpenSchema = z.object({ directory: z.string().min(1) });
export const processDocumentSchema = z.object({ documentId: z.string().uuid(), lang: z.string().regex(/^[A-Za-z0-9_+.-]+$/).default("jpn+eng") });
export const markOptionSchema = z.object({ key: z.string().regex(/^[A-Za-z0-9_.-]+$/), label: z.string().trim().min(1).max(100), bbox: bboxSchema });
export const templateRegionSchema = z.object({ id: z.string().uuid().optional(), page: z.number().int().min(0).default(0), key: z.string().regex(/^[A-Za-z0-9_.-]+$/), label: z.string().trim().min(1).max(100), kind: z.enum(["scalar", "table"]), bbox: bboxSchema, config: z.object({ lang: z.string().default("jpn+eng"), engine: z.enum(["local", "handwriting", "mark", "cloud", "local_then_cloud"]).default("local"), required: z.boolean().default(false), unit: z.string().max(30).optional(), normalization: z.string().max(100).optional(), mark: z.object({ shape: z.enum(["circle", "checkbox", "auto"]).default("auto"), mode: z.enum(["single", "multiple"]).default("single"), options: z.array(markOptionSchema).min(1).max(50) }).optional(), table: z.object({ header: z.enum(["none","single"]).default("single"), bodyTop: z.number().min(0).max(.9).default(.2), columns: z.array(z.object({ key: z.string().regex(/^[A-Za-z0-9_.-]+$/), label: z.string().min(1).max(100), x: z.number().min(0).max(1), w: z.number().positive().max(1) })).min(1).max(30) }).optional() }).default({ lang: "jpn+eng", engine: "local", required: false }) });
export const templateSaveSchema = z.object({ id: z.string().uuid().optional(), name: z.string().trim().min(1).max(120), scopePath: z.string().default(""), sourceDocumentId: z.string().uuid(), status: z.enum(["draft", "ready"]).default("draft"), regions: z.array(templateRegionSchema).min(1).max(100) });
export const tableColumnSchema = z.object({ key: z.string().regex(/^[A-Za-z0-9_.-]+$/), label: z.string().min(1).max(100), bbox: bboxSchema });
export const processTableSchema = z.object({ documentId: z.string().uuid(), page: z.number().int().min(0), tableKey: z.string().regex(/^[A-Za-z0-9_.-]+$/), name: z.string().min(1).max(100), columns: z.array(tableColumnSchema).min(1).max(30), lang: z.string().regex(/^[A-Za-z0-9_+.-]+$/).default("jpn+eng") });
export const correctionSchema = z.object({ resultId: z.string().uuid(), value: z.string().max(100_000), status: z.enum(["review", "confirmed", "corrected"]), undoOf: z.string().uuid().optional() });
export const secretSchema = z.object({ provider: providerSchema, apiKey: z.string().min(1).max(4096) });

export const aggregateExpressionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("column"), key: z.string().min(1) }),
  z.object({ kind: z.literal("literal"), value: z.union([z.string(), z.number(), z.boolean(), z.null()]) }),
  z.object({ kind: z.literal("binary"), op: z.enum(["+", "-", "*", "/"]), left: z.string().min(1), right: z.string().min(1) }),
]);
export const aggregateDefinitionSchema = z.object({
  id: z.string().uuid().optional(), name: z.string().trim().min(1).max(120),
  source: z.enum(["metadata", "table", "combined"]),
  tableKeys: z.array(z.string().min(1)).max(50).optional(),
  columns: z.array(z.string().min(1)).max(200), groupBy: z.array(z.string().min(1)).max(20),
  filters: z.array(z.object({ column: z.string().min(1), op: z.enum(["eq", "ne", "contains", "gt", "gte", "lt", "lte", "empty", "notEmpty"]), value: z.union([z.string(), z.number()]).optional() })).max(20),
  aggregates: z.array(z.object({ fn: z.enum(["count", "countDistinct", "sum", "avg", "min", "max"]), column: z.string().optional(), alias: z.string().min(1) })).max(50),
  computed: z.array(z.object({ alias: z.string().min(1), expression: aggregateExpressionSchema })).max(20),
  orderBy: z.array(z.object({ column: z.string().min(1), direction: z.enum(["asc", "desc"]) })).max(10),
});

export const exportRequestSchema = z.object({ mode: exportModeSchema, destination: z.string().min(1), definition: aggregateDefinitionSchema.optional() });
export const exportPreviewSchema = z.object({ mode: exportModeSchema, definition: aggregateDefinitionSchema.optional() });
export const cloudExtractSchema = z.object({ documentId: z.string().uuid(), page: z.number().int().min(0), key: z.string().regex(/^[A-Za-z0-9_.-]+$/), label: z.string().min(1).max(100), crop: bboxSchema, prompt: z.string().min(1).max(4000), consent: z.literal(true), primary: z.object({ provider: providerSchema, model: z.string().min(1).max(120) }), fallback: z.object({ enabled: z.boolean(), provider: providerSchema.optional(), model: z.string().max(120).optional() }), timeoutMs: z.number().int().min(1000).max(180000).default(60000) });

export type WorkspaceSummary = { id: string; name: string; directory: string; fileCount: number; reviewCount: number; confirmedCount: number };
export type MigrationItem = { source: string; destination: string; kind: "file" | "directory" | "managed-document" };
export type MigrationReport = { required: boolean; root: string; items: MigrationItem[]; conflicts: string[]; warnings: string[]; completed: boolean };
export type DocumentSummary = { id: string; originalName: string; relativePath: string; mimeType: string; size: number; pageCount: number; status: string; importedAt: string };
export type ProjectTreeCounts = { total: number; pending: number; errors: number; stale: number; completed: number };
export type ProjectTreeNode = { kind: "folder" | "file"; id: string; name: string; relativePath: string; depth: number; status?: string; counts?: ProjectTreeCounts; children?: ProjectTreeNode[]; document?: DocumentSummary };
export type TreeQuery = { search: string; statuses: string[]; sort: "natural" | "status"; expanded: string[] };
export type TreePatch = { type: "upsert"; document: DocumentSummary } | { type: "remove"; documentId: string };
export type ReviewSequence = { documentIds: string[]; currentIndex: number };
export type TemplateRegion = z.infer<typeof templateRegionSchema> & { id: string };
export type TemplateView = { id: string; name: string; scopePath: string; revision: number; status: "draft" | "ready"; sourceDocumentId: string; regions: TemplateRegion[] };
export type ReviewItem = { id: string; documentId: string; documentName: string; key: string; label: string; rawValue: string; correctedValue: string | null; normalizedValue: string | null; unit: string | null; confidence: number; status: string; provenance: { attempts?: Array<{ provider: AiProvider; model: string; latencyMs: number; usage?: Record<string, number>; error?: string }>; crop?: z.infer<typeof bboxSchema>; recognition?: { engine: string; selected?: string[]; scores?: Array<{key:string;label:string;score:number;selected:boolean}>; candidates?: Array<{text:string;confidence:number;preprocessing?:string;psm?:number}> } } | null };
export type TableView = { id: string; documentId: string; tableKey: string; name: string; columns: string[]; rows: Array<{ id: string; cells: Record<string, { id: string; value: string; normalizedValue: string | null; confidence: number; status: string }> }> };

export type OcrAppApi = {
  healthOcr(): Promise<{ tesseract: string; languages: string[]; tessdataPrefix: string }>;
  createWorkspace(input: z.input<typeof workspaceCreateSchema>): Promise<WorkspaceSummary>;
  openWorkspace(input: z.input<typeof workspaceOpenSchema>): Promise<WorkspaceSummary>;
  inspectWorkspace(directory: string): Promise<{ kind: "workspace" | "directory" | "missing"; directory: string }>;
  chooseWorkspace(mode: "create" | "open"): Promise<string | null>;
  inspectMigration(directory: string): Promise<MigrationReport>;
  executeMigration(directory: string): Promise<MigrationReport>;
  scanProject(): Promise<DocumentSummary[]>;
  onTreePatches(listener: (patches: TreePatch[]) => void): () => void;
  previewUrl(documentId: string, page?: number): Promise<string>;
  getTemplates(): Promise<TemplateView[]>;
  saveTemplate(input: z.input<typeof templateSaveSchema>): Promise<TemplateView>;
  applyTemplate(input: { templateId: string; currentDocumentId: string }): Promise<{ batchId: string; processed: number }>;
  markDocument(input: { documentId: string; status: "skipped" | "confirmed" }): Promise<void>;
  processDocument(input: z.input<typeof processDocumentSchema>): Promise<{ runId: string; fields: number; tables: number }>;
  processTable(input: z.input<typeof processTableSchema>): Promise<TableView>;
  cloudExtract(input: z.input<typeof cloudExtractSchema>): Promise<{ item: ReviewItem; attempts: Array<{ provider: AiProvider; model: string; latencyMs: number; usage?: Record<string, number>; error?: string }> }>;
  getDashboard(): Promise<{ workspace: WorkspaceSummary; documents: DocumentSummary[]; review: ReviewItem[]; tables: TableView[] }>;
  correct(input: z.input<typeof correctionSchema>): Promise<string>;
  setSecret(input: z.input<typeof secretSchema>): Promise<void>;
  hasSecret(provider: AiProvider): Promise<boolean>;
  exportCsv(input: z.input<typeof exportRequestSchema>): Promise<{ path: string; rows: number }>;
  previewExport(input: z.input<typeof exportPreviewSchema>): Promise<{ columns: string[]; rows: Array<Record<string, string | number | boolean | null>>; total: number; tableKeys: string[] }>;
  chooseExportPath(suggestedName: string): Promise<string | null>;
};

declare global { interface Window { ocrApp?: OcrAppApi } }
