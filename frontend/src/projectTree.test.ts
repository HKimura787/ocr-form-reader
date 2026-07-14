import { describe, expect, it } from "vitest";
import type { DocumentSummary } from "../electron/contracts";
import { buildProjectTree, flattenProjectTree, selectReviewSequence, virtualWindow } from "./projectTree";

const document=(id:string,relativePath:string,status="queued"):DocumentSummary=>({id,relativePath,originalName:relativePath.split("/").at(-1)!,mimeType:"image/png",size:1,pageCount:1,status,importedAt:"2026-01-01T00:00:00.000Z"});
const query=(overrides:Partial<Parameters<typeof flattenProjectTree>[1]>={})=>({search:"",statuses:new Set<string>(),sort:"natural" as const,expanded:new Set<string>(),...overrides});

describe("project tree",()=>{
  it("builds nested hierarchy and aggregates folder states",()=>{
    const tree=buildProjectTree([document("a","orders/2025/form2.png"),document("b","orders/2025/form10.png","error"),document("c","orders/readme.png","confirmed")]);
    const orders=tree[0];expect(orders.kind).toBe("folder");if(orders.kind!=="folder")return;
    expect(orders.counts).toEqual({total:3,pending:1,errors:1,stale:0,completed:1});
    const year=orders.children.find((node)=>node.kind==="folder");expect(year?.kind).toBe("folder");if(!year||year.kind!=="folder")return;
    expect(year.counts).toMatchObject({total:2,pending:1,errors:1});
  });

  it("filters by path and status while retaining ancestor folders",()=>{
    const tree=buildProjectTree([document("a","north/form.png","stale"),document("b","south/form.png","confirmed")]);
    const rows=flattenProjectTree(tree,query({search:"north",statuses:new Set(["stale"])}));
    expect(rows.map((row)=>row.relativePath)).toEqual(["north","north/form.png"]);
  });

  it("uses natural visible-tree order for the review sequence",()=>{
    const tree=buildProjectTree([document("10","forms/form10.png"),document("2","forms/form2.png"),document("1","forms/form1.png")]);
    const rows=flattenProjectTree(tree,query({expanded:new Set(["forms"])}));
    const sequence=selectReviewSequence(rows,"2");
    expect(sequence.documentIds).toEqual(["1","2","10"]);expect(sequence.previous?.id).toBe("1");expect(sequence.next?.id).toBe("10");
  });

  it("keeps a 10,000-document viewport bounded to visible rows plus overscan",()=>{
    const documents=Array.from({length:10_000},(_,index)=>document(String(index),`form${index}.png`));
    const rows=flattenProjectTree(buildProjectTree(documents),query());
    const windowed=virtualWindow(rows,4_400,440,44,8);
    expect(rows).toHaveLength(10_000);expect(windowed.rows.length).toBeLessThanOrEqual(26);expect(windowed.rows.length).toBeLessThan(rows.length);expect(windowed.totalHeight).toBe(440_000);
  });
});
