import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CARD_WIDTH, expiryCard } from "./cards.mjs";

export const ROOT_FONTS = "fonts";

let fontsCache;
function fonts(root) {
  fontsCache ??= [
    { name: "Inter", data: readFileSync(join(root, "fonts", "Inter-Regular.ttf")), weight: 400, style: "normal" },
    { name: "Inter", data: readFileSync(join(root, "fonts", "Inter-Bold.ttf")), weight: 700, style: "normal" },
  ];
  return fontsCache;
}

export async function renderExpiryPng(root, card, { scale = 2 } = {}) {
  const [{ default: satori }, { Resvg }] = await Promise.all([import("satori"), import("@resvg/resvg-js")]);
  const svg = await satori(expiryCard(card), { width: CARD_WIDTH, fonts: fonts(root) });
  const resvg = new Resvg(svg, { fitTo: { mode: "width", value: CARD_WIDTH * scale }, background: "#ffffff" });
  return resvg.render().asPng();
}
