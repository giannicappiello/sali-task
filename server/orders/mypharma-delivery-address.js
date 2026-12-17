function normalize(value) {
  return String(value ?? "").normalize("NFD").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function normalizeStreet(value) {
  return normalize(String(value ?? "").trim()
    .replace(/^v[.\s]*le\b\.?/i, "viale")
    .replace(/^p[.\s]*zza\b\.?/i, "piazza")
    .replace(/^c[.\s]*so\b\.?/i, "corso")
    .replace(/^l[.\s]*go\b\.?/i, "largo")
    .replace(/^v\.\s*/i, "via ")
    .replace(/(?:^|[\s,])n[.°]\s*(?=\d)/gi, " "));
}

function formattedAddress({ street, cap, city, province }) {
  return [street, [cap, city, province].filter(Boolean).join(" ")].filter(Boolean).join(", ");
}

function sameAddress(expected, candidate) {
  return normalizeStreet(expected.street) === normalizeStreet(candidate.street)
    && normalize(expected.cap) === normalize(candidate.cap)
    && normalize(expected.city) === normalize(candidate.city)
    && normalize(expected.province) === normalize(candidate.province);
}

const only = (rows) => rows.length === 1 ? rows[0] : null;

function flaggedDefault(address) {
  return [address.is_default, address.predefinito, address.is_primary].some((value) =>
    ["1", "TRUE", "SI"].includes(normalize(value)));
}

export function resolveMyPharmaAddress(order, addresses, client = {}) {
  const destination = order.destinazione_mexal || {};
  const expected = { street: destination.indirizzo, cap: destination.cap, city: destination.localita, province: destination.provincia };
  const workspaceAddress = String(order.indirizzo_spedizione || "").trim() || formattedAddress(expected);
  const candidates = (Array.isArray(addresses) ? addresses : []).flatMap((address) => {
    const id = Number(address.address_id);
    if (!Number.isSafeInteger(id) || id <= 0 || !address.address || !address.cap || !address.city || !address.provincia) return [];
    return [{
      id, address, street: [address.address, address.num_civico].filter(Boolean).join(" "),
      cap: address.cap, city: address.city, province: address.provincia,
    }];
  });
  const complete = Object.values(expected).every(Boolean);
  const matches = candidates.filter((candidate) => complete
    ? sameAddress(expected, candidate)
    : normalizeStreet([candidate.street, candidate.cap, candidate.city, candidate.province].join(" ")) === normalizeStreet(workspaceAddress));
  const eligible = matches.length ? matches : candidates;
  const defaults = eligible.filter(({ address }) => flaggedDefault(address));
  const labeledDefaults = eligible.filter(({ address }) =>
    ["DEFAULT", "PREDEFINITO", "PREDEFINITA"].includes(normalize(address.alias_address)));
  const legal = {
    street: [client.client_address_sede_legale, client.client_num_civico_sede_legale].filter(Boolean).join(" "),
    cap: client.client_cap_sede_legale, city: client.client_city_sede_legale, province: client.client_provincia_sede_legale,
  };
  const selected = only(eligible) || only(defaults) || (!defaults.length && only(labeledDefaults))
    || only(eligible.filter((candidate) => sameAddress(legal, candidate)));
  if (!selected) throw new Error("Nessun indirizzo di consegna MyPharma selezionabile in modo univoco.");
  return {
    addressId: selected.id,
    difference: matches.length ? null : { workspaceAddress, myPharmaAddress: formattedAddress(selected) },
  };
}
