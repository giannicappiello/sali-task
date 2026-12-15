const NON_PRODUCTS = new Set(["ACC", "STORNO", "ARTGEN", "SCNINC"]);
const codeOf = (value) => String(value ?? "").trim();
const productCode = (value) => {
  const code = codeOf(value);
  return NON_PRODUCTS.has(code.toUpperCase()) ? "" : code;
};
const projection = "codice,codice_mexal,categoria,categoria_mexal";

export async function loadInvoiceProductCategories(client, lines) {
  const codes = [...new Set(lines.map((line) => productCode(line.codice_articolo)).filter(Boolean))];
  const result = new Map();

  for (let start = 0; start < codes.length; start += 100) {
    const chunk = codes.slice(start, start + 100);
    const [current, legacy] = await Promise.all(["codice_mexal", "codice"].map((key) =>
      client.from("prodotti").select(projection).in(key, chunk)));
    if (current.error || legacy.error) throw current.error || legacy.error;
    const collect = (rows, key) => {
      const byCode = new Map();
      for (const product of rows || []) {
        const code = codeOf(product[key]);
        const category = codeOf(product.categoria) || codeOf(product.categoria_mexal);
        if (!category || !chunk.includes(code)) continue;
        if (!byCode.has(code)) byCode.set(code, category);
        else if (byCode.get(code) !== category) byCode.set(code, "");
      }
      return byCode;
    };
    const byMexal = collect(current.data, "codice_mexal");
    const byLegacy = collect(legacy.data, "codice");
    for (const code of chunk) result.set(code, byMexal.get(code) ?? byLegacy.get(code) ?? "");
  }
  return result;
}

export function invoiceProductCategory(categories, code) {
  return categories.get(productCode(code)) || "";
}
