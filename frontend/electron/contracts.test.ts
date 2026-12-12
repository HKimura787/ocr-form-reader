import { describe, expect, it } from "vitest";
import { aggregateDefinitionSchema, cloudExtractSchema, templateRegionSchema } from "./contracts";

describe("validated UI contracts", () => {
  it("rejects cloud extraction without explicit crop consent", () => {
    const base = { documentId: "00000000-0000-4000-8000-000000000001", page: 0, key: "value", label: "値", crop: { x: 0, y: 0, w: 1, h: 1 }, prompt: "extract", primary: { provider: "openai", model: "m" }, fallback: { enabled: false }, timeoutMs: 1000 };
    expect(() => cloudExtractSchema.parse({ ...base, consent: false })).toThrow(); expect(cloudExtractSchema.parse({ ...base, consent: true }).consent).toBe(true);
  });
  it("accepts visual aggregate AST and strips any free SQL surface", () => {
    const definition = aggregateDefinitionSchema.parse({ name: "集計", source: "table", tableKeys: ["items"], columns: [], groupBy: ["category"], filters: [{ column: "amount", op: "gte", value: 10 }], aggregates: [{ fn: "sum", column: "amount", alias: "total" }], computed: [{ alias: "double", expression: { kind: "binary", op: "*", left: "total", right: "total" } }], orderBy: [{ column: "total", direction: "desc" }], sql: "DROP TABLE documents" });
    expect(definition).not.toHaveProperty("sql"); expect(definition.aggregates[0].fn).toBe("sum");
  });
  it("validates local handwriting and dedicated mark recognition settings", () => {
    const base={page:0,key:"answer",label:"回答",kind:"scalar" as const,bbox:{x:.1,y:.2,w:.7,h:.1}};
    expect(templateRegionSchema.parse({...base,config:{lang:"jpn",engine:"handwriting",required:false}}).config.engine).toBe("handwriting");
    const mark=templateRegionSchema.parse({...base,config:{lang:"jpn",engine:"mark",required:true,mark:{shape:"circle",mode:"single",options:[{key:"yes",label:"はい",bbox:{x:0,y:0,w:.4,h:1}},{key:"no",label:"いいえ",bbox:{x:.5,y:0,w:.4,h:1}}]}}});
    expect(mark.config.mark?.options).toHaveLength(2);
    expect(()=>templateRegionSchema.parse({...base,config:{lang:"jpn",engine:"mark",required:false,mark:{shape:"auto",mode:"single",options:[]}}})).toThrow();
  });
});
