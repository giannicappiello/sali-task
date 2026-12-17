import { buildMexalClient, getArticleCode, loadFullArticle, mexalNetAvailability } from "../mexal/sync-products.js";

const stockFields = ["qta_inventario", "qta_carico", "qta_scarico"];
const batchSize = 6;

export async function readMyPharmaAvailability(codes, { mexal = buildMexalClient({ timeoutMs: 8_000 }) } = {}) {
  const uniqueCodes = [...new Set(codes)];
  const availableByCode = new Map();
  const started = Date.now();
  for (let offset = 0; offset < uniqueCodes.length; offset += batchSize) {
    if (Date.now() - started >= 120_000) throw new Error("Tempo esaurito nella verifica delle giacenze Mexal.");
    await Promise.all(uniqueCodes.slice(offset, offset + batchSize).map(async (code) => {
      try {
        const article = await loadFullArticle(mexal, code);
        const hasStock = stockFields.some((field) => String(article?.[field] ?? "").trim() !== "");
        const validStock = stockFields.every((field) => {
          const value = String(article?.[field] ?? "").trim();
          return !value || Number.isFinite(Number(value.replace(",", ".")));
        });
        if (getArticleCode(article) !== code || !hasStock || !validStock) throw new Error("Disponibilità non verificabile.");
        availableByCode.set(code, mexalNetAvailability(article).value);
      } catch {
        throw new Error(`Giacenza Mexal non verificabile per l’articolo ${code}.`);
      }
    }));
  }
  return availableByCode;
}

function subtractQuantity(total, quantity) {
  return quantity === 0 ? total : Number((total - quantity).toPrecision(15));
}

function productTotal(products) {
  return products.reduce((sum, product) => {
    const cents = Number(product.product_price.replace(",", ""));
    return sum + Math.round(cents * product.ordered_quantity);
  }, 0);
}

export function splitMyPharmaOrder(payload, codes, availableByCode) {
  const remaining = new Map(availableByCode);
  const main = [];
  const backorder = [];
  const indexes = { principale: [], stralcio: [] };

  for (const [index, product] of payload.prodotti.entries()) {
    const code = codes[index];
    const available = remaining.get(code);
    if (!Number.isFinite(available)) throw new Error(`Giacenza Mexal non verificabile per l’articolo ${code}.`);
    const quantity = product.ordered_quantity;
    const assigned = Math.min(quantity, Math.max(0, available));
    const shortage = subtractQuantity(quantity, assigned);
    remaining.set(code, subtractQuantity(Math.max(0, available), assigned));
    if (assigned > 0) {
      main.push({ ...product, ordered_quantity: assigned });
      indexes.principale.push(index);
    }
    if (shortage > 0) {
      backorder.push({ ...product, ordered_quantity: shortage });
      indexes.stralcio.push(index);
    }
  }

  if (productTotal(main) + productTotal(backorder) !== productTotal(payload.prodotti)) {
    throw new Error("Lo stralcio altererebbe l’imponibile confermato per effetto degli arrotondamenti.");
  }
  const { spese_trasporto, ...order } = payload;
  return {
    indexes,
    principale: main.length ? { ...payload, prodotti: main } : null,
    stralcio: backorder.length ? {
      ...order,
      prodotti: backorder,
      order_note: "stralcio",
      ...(main.length ? {} : { spese_trasporto }),
    } : null,
  };
}
