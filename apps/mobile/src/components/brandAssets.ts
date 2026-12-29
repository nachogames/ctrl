import type { AppIcon } from "@t3tools/contracts/settings";

import type { BrandMarkVariant } from "../lib/mobileBranding";

// 180px touch icons: the mark renders at 44pt at most, so 1024px sources waste decode memory.
const BRAND_MARK_SOURCES: Record<BrandMarkVariant, Record<AppIcon, number>> = {
  development: {
    outline: require("../../../../assets/dev/blueprint-outline-web-apple-touch-180.png"),
    solid: require("../../../../assets/dev/blueprint-web-apple-touch-180.png"),
    mac: require("../../../../assets/dev/blueprint-mac-web-apple-touch-180.png"),
  },
  preview: {
    outline: require("../../../../assets/nightly/nightly-outline-web-apple-touch-180.png"),
    solid: require("../../../../assets/nightly/nightly-web-apple-touch-180.png"),
    mac: require("../../../../assets/nightly/nightly-mac-web-apple-touch-180.png"),
  },
  production: {
    outline: require("../../../../assets/prod/black-outline-web-apple-touch-180.png"),
    solid: require("../../../../assets/prod/t3-black-web-apple-touch-180.png"),
    mac: require("../../../../assets/prod/black-mac-web-apple-touch-180.png"),
  },
};

export function resolveBrandMarkSource(variant: BrandMarkVariant, design: AppIcon): number {
  return BRAND_MARK_SOURCES[variant][design];
}
