import { useId, useState } from 'react';
import CrmRemoteDetailTable from './CrmRemoteDetailTable';
import CrmProductPurchaseTable from './CrmProductPurchaseTable';
import CrmRemoteProductBreakdown from './CrmRemoteProductBreakdown';
import CrmProductAgents from './CrmProductAgents';
import { formatMoney } from './crmConfig';

export default function CrmProductCategoryTable({ parameters }) {
  const [expanded, setExpanded] = useState(() => new Map());
  const prefix = useId();
  const regionId = row => prefix + encodeURIComponent(row.product_category);
  const labels = { products: 'Prodotti', documents: 'Documenti', customers: 'Clienti', agents: 'Agenti' };
  const control = (row, mode, label) => {
    const open = expanded.get(row.product_category) === mode;
    return <button type="button" className="crm-product-expand" aria-expanded={open}
      aria-controls={open ? regionId(row) : undefined}
      aria-label={`${row.product_category}: ${label} ${labels[mode].toLocaleLowerCase('it')}. ${open ? 'Chiudi' : 'Apri'} dettaglio`}
      onClick={() => setExpanded(current => { const next = new Map(current); if (open) next.delete(row.product_category); else next.set(row.product_category, mode); return next; })}>
      {open ? '▾' : '▸'} {label}
    </button>;
  };
  const columns = [
    { key: 'product_category', label: 'Categoria prodotto', value: row => row.product_category },
    { key: 'products', label: 'Prodotti', remoteFormat: 'number', value: row => row.products,
      render: row => control(row, 'products', row.products) },
    { key: 'quantity', label: 'Quantità', remoteFormat: 'number', value: row => Number(row.quantity).toLocaleString('it-IT') },
    { key: 'net_amount', label: 'Importo netto', remoteFormat: 'money', value: row => formatMoney(row.net_amount) + (row.unknown_amounts ? ' (parziale)' : '') },
    ...['documents', 'customers', 'agents'].map(key => ({ key, label: labels[key], remoteFormat: 'number', value: row => row[key], render: row => control(row, key, row[key] ?? '—') })),
  ];
  return <CrmRemoteDetailTable source="crm_product_category_groups" parameters={parameters} columns={columns}
    mapRow={row => ({ ...row, id: row.product_category })}
    renderExpanded={row => expanded.has(row.product_category) ? <section id={regionId(row)} className="crm-customer-invoice-detail" aria-label={`${labels[expanded.get(row.product_category)]} · ${row.product_category}`}>
      <h3>{row.product_category} · {labels[expanded.get(row.product_category)]}</h3>
      {expanded.get(row.product_category) === 'products'
        ? <CrmProductPurchaseTable remote remoteSource="crm_product_category_products" parameters={{ ...parameters, p_product_category: row.product_category }} />
        : expanded.get(row.product_category) === 'agents'
          ? <CrmProductAgents remoteSource="crm_product_category_agents" parameters={{ ...parameters, p_product_category: row.product_category }} />
          : <CrmRemoteProductBreakdown remoteSource="crm_product_category_lines" mode={expanded.get(row.product_category)} parameters={{ ...parameters, p_product_category: row.product_category }} />}
    </section> : null} />;
}
