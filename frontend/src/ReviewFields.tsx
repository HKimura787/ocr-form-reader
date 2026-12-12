import type { Field } from "./review";
export function ReviewFields({
  fields,
  selected,
  select,
  edits,
  setValue,
  confirm,
  busy,
}: {
  fields: Field[];
  selected?: string;
  select: (field: Field) => void;
  edits: Record<string, string>;
  setValue: (field: Field, value: string) => void;
  confirm: (field: Field, value: string) => void;
  busy: boolean;
}) {
  return (
    <div className="fields">
      {fields.map((field) => {
        const value = edits[field.id] ?? field.value;
        const dirty = value !== field.value;
        const failed = field.status === "review" && !field.raw.trim();
        const state = dirty
          ? "変更中"
          : field.status === "confirmed"
            ? "確認済み"
            : field.status === "corrected"
              ? "訂正済み"
              : failed
                ? "空欄"
                : "要確認";
        return (
          <article
            className={`field ${field.id === selected ? "selected" : ""} ${dirty ? "editing" : failed ? "err" : field.status}`}
            key={field.id}
            id={`field-${field.id}`}
            onFocus={() => select(field)}
            onClick={() => select(field)}
          >
            <div className="field-top">
              <span className="field-id">{field.number}</span>
              <span className="field-name">{field.label}</span>
              <span className="status">{state}</span>
            </div>
            <label htmlFor={field.id}>読み取り値{field.required ? "（必須）" : ""}</label>
            <textarea
              id={field.id}
              className="value"
              rows={Math.min(6, Math.max(1, value.split("\n").length, Math.ceil(value.length / 20)))}
              value={value}
              disabled={busy}
              placeholder="原本を見て入力してください"
              onChange={(event) => setValue(field, event.target.value)}
            />
            {field.requiresReview && field.status === "review" && (
              <p className="field-warning">文字と画像が混在しています。画像内の値を確認してください。</p>
            )}
            <div className="meta">
              <span className={field.confidence < 0.92 ? "confidence-low" : ""}>
                信頼度 {Math.round(field.confidence * 100)}%
              </span>
              {field.attempts?.at(-1)?.provider && <span>{field.attempts.at(-1)?.provider}</span>}
              {value !== field.raw && <span>原文　{field.raw || "空欄"}</span>}
            </div>
            {field.attempts?.length ? (
              <details>
                <summary>読み取り履歴</summary>
                {field.attempts.map((a, i) => (
                  <p key={i}>
                    {a.provider}/{a.model} ・ {a.latencyMs}ms ・ 入力 {a.usage?.inputTokens ?? 0} / 出力{" "}
                    {a.usage?.outputTokens ?? 0} {a.error}
                  </p>
                ))}
              </details>
            ) : null}
            <div className="field-actions">
              {dirty && (
                <button className="small" onClick={() => setValue(field, field.value)}>
                  変更を破棄
                </button>
              )}
              {value !== field.raw && (
                <button className="small" onClick={() => setValue(field, field.raw)}>
                  原文に戻す
                </button>
              )}
              {(dirty || field.status === "review") && (
                <button
                  className="small confirm"
                  disabled={busy || (field.required && !value.trim())}
                  onClick={() => confirm(field, value)}
                >
                  {value.trim() ? "この値で確定" : "空欄で確定"}
                </button>
              )}
            </div>
          </article>
        );
      })}
    </div>
  );
}
