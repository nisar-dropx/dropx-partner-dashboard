/** Card -> PNG (satori for SVG, resvg for rasterising). Pure JS: no browser needed on the VM. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./env.mjs";
import { CARD_WIDTH, cardElement } from "./cards.mjs";

let fontsCache;
function fonts() {
  fontsCache ??= [
    { name: "Inter", data: readFileSync(join(ROOT, "fonts", "Inter-Regular.ttf")), weight: 400, style: "normal" },
    { name: "Inter", data: readFileSync(join(ROOT, "fonts", "Inter-Bold.ttf")), weight: 700, style: "normal" },
  ];
  return fontsCache;
}

/** satori lays the card out at CARD_WIDTH and computes the height itself. Returns a PNG Buffer. */
export async function renderCardPng(card, { scale = 2 } = {}) {
  const [{ default: satori }, { Resvg }] = await Promise.all([import("satori"), import("@resvg/resvg-js")]);
  const svg = await satori(cardElement(card), { width: CARD_WIDTH, fonts: fonts() });
  const resvg = new Resvg(svg, { fitTo: { mode: "width", value: CARD_WIDTH * scale }, background: "#ffffff" });
  return resvg.render().asPng();
}
