// Draw the synthetic eval receipts as PNGs (eval/images/<id>.png). The PNGs are committed, so this
// only needs to run after editing receipts.ts. Uses the locally installed Google Chrome.
//
//   pnpm --filter @jodmubmib/functions eval:render
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { EVAL_RECEIPTS, type EvalReceipt } from "./receipts";

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, "images");

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function html(r: EvalReceipt): string {
  const [shop = "", ...rest] = r.header;
  const cols = r.lang === "th" ? ["รายการ", "จำนวน", "ราคา/หน่วย"] : ["Item", "Qty", "Unit price"];
  const rows = r.lines
    .map(([name, qty, price]) => `<tr><td>${escape(name)}</td><td class="n">${qty}</td><td class="n">${price}</td></tr>`)
    .join("");
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    body { margin: 0; background: ${r.photo ? "#8a8a84" : "#fff"}; font-family: "Sukhumvit Set", Thonburi, sans-serif; }
    .paper { width: 460px; margin: ${r.photo ? "40px" : "0"}; padding: 28px 30px; background: #fdfdf8; color: #222;
             transform: ${r.photo ? "rotate(-2.2deg)" : "none"}; box-shadow: ${r.photo ? "0 6px 18px rgba(0,0,0,.35)" : "none"}; }
    h1 { font-size: 22px; margin: 0 0 6px; text-align: center; }
    p { margin: 2px 0; font-size: 15px; }
    .title { text-align: center; font-weight: 600; margin-bottom: 12px; }
    table { width: 100%; border-collapse: collapse; margin: 14px 0; font-size: 15px; }
    th, td { border-bottom: 1px dashed #999; padding: 6px 2px; text-align: left; }
    .n { text-align: right; white-space: nowrap; }
    .foot p { text-align: right; }
    .foot p:last-child { text-align: left; font-size: 13px; margin-top: 10px; }
  </style></head><body><div class="paper" id="paper">
    <h1>${escape(shop)}</h1>
    ${rest.map((line, i) => `<p class="${i === 0 ? "title" : ""}">${escape(line)}</p>`).join("")}
    <table><thead><tr><th>${cols[0]}</th><th class="n">${cols[1]}</th><th class="n">${cols[2]}</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="foot">${r.footer.map((line) => `<p>${escape(line)}</p>`).join("")}</div>
  </div></body></html>`;
}

await mkdir(outDir, { recursive: true });
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ deviceScaleFactor: 2, viewport: { width: 620, height: 900 } });
  for (const receipt of EVAL_RECEIPTS) {
    await page.setContent(html(receipt));
    const target = receipt.photo ? page.locator("body") : page.locator("#paper");
    const file = path.join(outDir, `${receipt.id}.png`);
    await target.screenshot({ path: file });
    console.log(`wrote ${path.relative(process.cwd(), file)}`);
  }
} finally {
  await browser.close();
}
