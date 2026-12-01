/** Shared return-reason constants — safe for client + server imports. */

export type ReturnReasonCode =
  | "WRONG_ITEM"
  | "SIZE_TOO_SMALL"
  | "SIZE_TOO_LARGE"
  | "DEFECTIVE"
  | "NOT_AS_DESCRIBED"
  | "UNWANTED"
  | "OTHER";

export const RETURN_REASON_OPTIONS: Array<{
  code: ReturnReasonCode;
  label: string;
}> = [
  { code: "WRONG_ITEM", label: "Received the wrong item" },
  { code: "SIZE_TOO_SMALL", label: "Size too small" },
  { code: "SIZE_TOO_LARGE", label: "Size too large" },
  { code: "DEFECTIVE", label: "Damaged or defective" },
  { code: "NOT_AS_DESCRIBED", label: "Not as described" },
  { code: "UNWANTED", label: "Changed my mind" },
  { code: "OTHER", label: "Other" },
];

export function reasonLabel(code: string) {
  return RETURN_REASON_OPTIONS.find((r) => r.code === code)?.label || code;
}
