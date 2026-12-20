export const INTERNAL_LOGISTICS_SCREENS = ["magazzino.allestisci_ordini", "logistica.calendario"];

export function isExternalCustomer(profile, scope) {
  return /client|portal/i.test(profile?.ruoli?.nome || "")
    || Boolean(scope?.customerCode || scope?.customerCodes?.length)
    || ["cliente", "customer"].includes(scope?.mode);
}

export function internalLogisticsScreenDenied(screenCode, profile, scope) {
  return INTERNAL_LOGISTICS_SCREENS.includes(screenCode) && isExternalCustomer(profile, scope);
}

export function internalLogisticsModuleDenied(moduleCode, links, profile, scope) {
  if (!isExternalCustomer(profile, scope)) return false;
  const screens = links.filter((link) => link.modulo_codice === moduleCode && link.visibile_menu !== false);
  return screens.length > 0 && screens.every((link) => INTERNAL_LOGISTICS_SCREENS.includes(link.schermata_codice));
}
