import type { ReviewItem, TableView, TemplateView, TemplateRegion } from "../electron/contracts";

export type Status = "review" | "corrected" | "confirmed";
export type Edit = {
  id: string;
  before: string;
  after: string;
  beforeStatus: Status;
  afterStatus: Status;
  correctionId: string;
};
export type Field = {
  id: string;
  documentId: string;
  label: string;
  value: string;
  raw: string;
  status: Status;
  confidence: number;
  page: number;
  bbox?: TemplateRegion["bbox"];
  regionId: string;
  attempts?: NonNullable<ReviewItem["provenance"]>["attempts"];
  required: boolean;
  number: number;
  requiresReview?: boolean;
};
const statusOf = (status: string): Status =>
  status === "confirmed" || status === "corrected" ? status : "review";

export function indexFields(items: ReviewItem[], tables: TableView[], templates: TemplateView[]) {
  const groups = new Map<string, Field[]>();
  const revisions = new Map(templates.map((t) => [t.id, t]));
  const numbers = new Map<string, Map<string, number>>();
  function add(field: Omit<Field, "number">) {
    const fields = groups.get(field.documentId) ?? [];
    const seen = numbers.get(field.documentId) ?? new Map<string, number>();
    if (!seen.has(field.regionId)) seen.set(field.regionId, seen.size + 1);
    fields.push({ ...field, number: seen.get(field.regionId)! });
    numbers.set(field.documentId, seen);
    groups.set(field.documentId, fields);
  }
  for (const item of items) {
    const region = revisions.get(item.provenance?.templateId ?? "")?.regions.find((r) => r.key === item.key);
    add({
      id: item.id,
      documentId: item.documentId,
      label: item.label,
      value: item.correctedValue ?? item.rawValue,
      raw: item.rawValue,
      status: statusOf(item.status),
      confidence: item.confidence,
      page: (region?.page ?? item.provenance?.page ?? 0) + 1,
      bbox: item.provenance?.crop ?? region?.bbox,
      regionId: item.id,
      requiresReview: item.provenance?.requiresReview,
      required: region?.config.required ?? false,
      attempts: item.provenance?.attempts,
    });
  }
  for (const table of tables) {
    const region = revisions.get(table.templateId ?? "")?.regions.find((r) => r.key === table.tableKey);
    table.rows.forEach((row, index) =>
      table.columns.forEach((key) => {
        const cell = row.cells[key];
        if (!cell) return;
        const column = region?.config.table?.columns.find((c) => c.key === key);
        add({
          id: cell.id,
          documentId: table.documentId,
          label: `${table.name} ・ ${index + 1}行目 ・ ${column?.label ?? key}`,
          value: cell.value,
          raw: cell.rawValue ?? cell.value,
          status: statusOf(cell.status),
          confidence: cell.confidence,
          page: (region?.page ?? 0) + 1,
          bbox: region?.bbox,
          regionId: table.id,
          required: false,
        });
      }),
    );
  }
  return groups;
}
