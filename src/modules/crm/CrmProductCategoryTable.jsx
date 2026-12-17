import { useId, useState } from 'react';
import CrmRemoteDetailTable from './CrmRemoteDetailTable';
import CrmProductPurchaseTable from './CrmProductPurchaseTable';
import { formatMoney } from './crmConfig';

export default function CrmProductCategoryTable({ parameters }) {
  const [expanded, setExpanded] = useState(() => new Set());
  const prefix = useId();
  const regionId = row => prefix + encodeURIComponent(row.product_category);
  const columns = [
    { key: 'product_category', label: 'Categoria prodotto', value: row => row.product_category },
    { key: 'products', label: 'Prodotti', remoteFormat: 'number', value: row => row.products,
      render: row => <button type="button" className="crm-product-expand" aria-expanded={expanded.has(row.product_category)}
        aria-controls={expanded.has(row.product_category) ? regionId(row) : undefined}
        aria-label={`${row.product_category}: ${row.products} prodotti. ${expanded.has(row.product_category) ? 'Chiudi' : 'Apri'} dettaglio`}
        onClick={() => setExpanded(current => { const next = new Set(current); if (next.has(row.product_category)) next.delete(row.product_category); else next.add(row.product_category); return next; })}>
        {expanded.has(row.product_category) ? '▾' : '▸'} {row.products}
      </button> },
    { key: 'quantity', label: 'Quantità', remoteFormat: 'number', value: row => Number(row.quantity).toLocaleString('it-IT') },
    { key: 'net_amount', label: 'Importo netto', remoteFormat: 'money', value: row => formatMoney(row.net_amount) + (row.unknown_amounts ? ' (parziale)' : '') },
  ];
  return <CrmRemoteDetailTable source="crm_product_category_groups" parameters={parameters} columns={columns}
    mapRow={row => ({ ...row, id: row.product_category })}
    renderExpanded={row => expanded.has(row.product_category) ? <section id={regionId(row)} className="crm-customer-invoice-detail" aria-label={`Prodotti · ${row.product_category}`}>
      <h3>{row.product_category}</h3>
      <CrmProductPurchaseTable remote remoteSource="crm_product_category_products" parameters={{ ...parameters, p_product_category: row.product_category }} />
    </section> : null} />;
}
