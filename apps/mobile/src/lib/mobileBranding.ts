export type MobileStageLabel = "Dev" | "Nightly";

export function resolveMobileStageLabel(appVariant: unknown): MobileStageLabel | null {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- release channel names
  if (appVariant === "development") return "Dev";
  // oxlint-disable-next-line t3code/no-untranslated-copy -- release channel names
  if (appVariant === "preview") return "Nightly";
  return null;
}

export const MOBILE_APP_BASE_NAME = "Ctrl";

export type BrandMarkVariant = "development" | "preview" | "production";

export function resolveBrandMarkVariant(appVariant: unknown): BrandMarkVariant {
  if (appVariant === "development") return "development";
  if (appVariant === "preview") return "preview";
  return "production";
}
