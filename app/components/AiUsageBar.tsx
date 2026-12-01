export type AiUsageBarProps = {
  percent: number;
  unlimited?: boolean;
  planName?: string | null;
};

/** Settings / Plans only — percentage, no raw token counts. */
export function AiUsageBar({ percent, unlimited, planName }: AiUsageBarProps) {
  const tone =
    unlimited || percent < 70 ? "#008060" : percent < 90 ? "#b98900" : "#d72c0d";
  const label = unlimited
    ? `AI usage · Unlimited${planName ? ` · ${planName}` : ""}`
    : `AI usage · ${percent}% used${planName ? ` · ${planName}` : ""}`;

  return (
    <div
      style={{
        marginBottom: 14,
        padding: "12px 14px",
        borderRadius: 10,
        border: "1px solid #e1e3e5",
        background: "#fafbfc",
        fontSize: 13,
        color: "#202223",
      }}
    >
      <div style={{ fontWeight: 600, marginBottom: 8 }}>{label}</div>
      {!unlimited ? (
        <div
          style={{
            height: 8,
            borderRadius: 99,
            background: "#e1e3e5",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              width: `${Math.min(100, Math.max(0, percent))}%`,
              height: "100%",
              background: tone,
              transition: "width .3s ease",
            }}
          />
        </div>
      ) : null}
    </div>
  );
}
