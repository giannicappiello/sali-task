const endpoint = "/api/mexal/automation?route=second-brain";

const calls = {
  priority_lookup: ({ query }) => ["MES_PRIORITY_LOOKUP", { query }],
  priority_materials: ({ orderNumber }) => ["MES_PRIORITY_MATERIALS", { orderNumber }],
  priority_status: ({ id }) => ["MES_PRIORITY_STATUS", { id }],
  priority_history: () => ["MES_PRIORITY_HISTORY", {}],
  priority_simulate: ({ input }) => ["MES_PRIORITY_SIMULATE", input],
  priority_propose: ({ input }) => ["MES_PRIORITY_REVISE", input],
};

export async function requestPriority(token, action, input = {}, transport = fetch) {
  if (!token) throw new Error("Accedi a Workspace per consultare le prenotazioni MES.");
  if (!Object.hasOwn(calls, action)) throw new Error("Operazione priorità non disponibile.");
  const [name, args] = calls[action](input);
  const response = await transport(endpoint, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "call", name, arguments: args }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success === false)
    throw new Error(data.error || data.message || "Consultazione MES non riuscita.");
  if (!data.result || typeof data.result !== "object")
    throw new Error("Risposta MES incompleta. Nessuna conferma eseguita.");
  return data.result;
}

export function priorityReviewUrl(proposal) {
  if (proposal?.tool !== "MES_PRIORITY_REVISE" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(proposal.id || ""))
    throw new Error("Proposta priorità non valida. Rileggere lo stato prima di riprovare.");
  return `/assistente-ai?${new URLSearchParams({ view: "review", kind: "controlled", proposalId: proposal.id })}`;
}
