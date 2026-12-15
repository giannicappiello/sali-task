import test from "node:test";
import assert from "node:assert/strict";
import { invoiceProductCategory, loadInvoiceProductCategories } from "./invoiceProductCategories.js";

function fixture(products = [], error = null) {
  const calls = [];
  return {
    calls,
    from(table) {
      assert.equal(table, "prodotti");
      return { select: () => ({ in: async (key, codes) => {
        calls.push({ key, codes });
        return { data: products.filter((p) => codes.includes(p[key])), error };
      } }) };
    },
  };
}

test("actual product category is preferred, matching the invoice's Mexal article code", async () => {
  const client = fixture([
    { codice: "ALIAS", codice_mexal: "IT0035", categoria: "Body Care - Massaggio", categoria_mexal: "Other", categoria_statistica_articolo: 1 },
    { codice: "IT0035", codice_mexal: "OTHER", categoria: "Wrong fallback" },
    { codice: "LOCAL", categoria_mexal: "Fallback" },
  ]);
  const categories = await loadInvoiceProductCategories(client, [" IT0035 ", "IT0035", "LOCAL", "UNKNOWN"].map(codice_articolo => ({ codice_articolo })));
  assert.equal(invoiceProductCategory(categories, "IT0035"), "Body Care - Massaggio");
  assert.equal(invoiceProductCategory(categories, "LOCAL"), "Fallback");
  assert.equal(invoiceProductCategory(categories, "UNKNOWN"), "");
  assert.equal(client.calls[0].codes.length, 3);
});

test("non-product and blank invoice lines are never queried or categorised", async () => {
  const client = fixture([{ codice: "ACC", categoria: "Wrong" }]);
  assert.equal((await loadInvoiceProductCategories(client, ["acc", " STORNO ", "SCNINC", "ARTGEN", null].map(codice_articolo => ({ codice_articolo })))).size, 0);
  assert.equal(client.calls.length, 0);
});

test("category lookup errors propagate rather than inventing a classification", async () => {
  await assert.rejects(loadInvoiceProductCategories(fixture([], new Error("offline")), [{ codice_articolo: "IT0035" }]), /offline/);
});
