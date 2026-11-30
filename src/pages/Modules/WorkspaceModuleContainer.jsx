import { useEffect, useMemo, useState } from "react";
import { LayoutGrid } from "lucide-react";
import { Navigate, useLocation, useParams } from "react-router-dom";
import ModuleContainerLayout from "../../components/ModuleContainerLayout";
import { useAuth } from "../../contexts/AuthContext";
import { supabase } from "../../lib/supabaseClient";
import { getModuleIcon } from "../../config/moduleIcons";
import { initialModuleScreen } from "../../config/workspaceNavigation";
import { requestProgremesWorkspaceWindow } from "../ProgreMes/progremesWindow";

export default function WorkspaceModuleContainer({ configuredModuleCode = "", openInitialScreen = false }) {
  const { moduleCode: routeModuleCode = "" } = useParams();
  const moduleCode = configuredModuleCode || routeModuleCode;
  const location = useLocation();
  const { hasModuleAccess, hasScreenAccess, getModuleScreenGrant, canUseScreen, isAdminUser } = useAuth();
  const [catalog, setCatalog] = useState({ module: null, screens: [], links: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const allowed = hasModuleAccess(moduleCode) || Boolean(getModuleScreenGrant(moduleCode));

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError("");
      try {
        const queries = [
          supabase.from("workspace_moduli").select("codice,nome,descrizione,attivo,tipo,icona").eq("codice", moduleCode).eq("attivo", true).maybeSingle(),
          supabase.from("workspace_schermate").select("codice,nome,descrizione,provider,percorso,attiva,area,icona,metadati").eq("attiva", true),
          supabase.from("workspace_moduli_schermate").select("schermata_codice,ordine,predefinita,visibile_menu").eq("modulo_codice", moduleCode).eq("visibile_menu", true).order("ordine"),
        ];
        const [moduleResult, screensResult, linksResult] = await Promise.all(queries);
        const loadError = moduleResult.error || screensResult.error || linksResult.error;
        if (loadError) throw loadError;
        if (active) setCatalog({ module: moduleResult.data, screens: screensResult.data || [], links: linksResult.data || [] });
      } catch (loadError) {
        if (active) setError(loadError?.message || "Caricamento del modulo non riuscito.");
      } finally {
        if (active) setLoading(false);
      }
    }
    const timer = window.setTimeout(() => void load(), 0);
    const refresh = () => void load();
    window.addEventListener("workspace:module-catalog-changed", refresh);
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.removeEventListener("workspace:module-catalog-changed", refresh);
    };
  }, [moduleCode]);

  const screens = useMemo(() => {
    const screenByCode = new Map(catalog.screens.map((screen) => [screen.codice, screen]));
    return catalog.links
      .map((link) => ({ ...screenByCode.get(link.schermata_codice), ordine: link.ordine }))
      .filter((screen) => screen.codice && screen.metadati?.kind !== "topic")
      .filter((screen) => screen.percorso && !screen.percorso.includes("/:") && screen.percorso.replace(/\/$/, "") !== location.pathname.replace(/\/$/, ""))
      .filter((screen) => hasScreenAccess(screen.codice, moduleCode))
      .filter((screen) => !screen.metadati?.admin_only || isAdminUser || screen.codice === "impostazioni.hr")
      .filter((screen) => canUseScreen(screen.codice, "lettura"));
  }, [canUseScreen, catalog.links, catalog.screens, hasScreenAccess, isAdminUser, moduleCode, location.pathname]);

  const ModuleIcon = getModuleIcon(catalog.module?.icona, LayoutGrid);

  if (!loading && !allowed) return <Navigate to="/home" replace />;
  const initial = openInitialScreen ? initialModuleScreen(catalog.links, screens) : null;
  if (!loading && !error && allowed && initial) return <Navigate
    to={{ pathname: initial.percorso, search: location.search }}
    state={{ ...location.state, workspaceModuleCode: moduleCode }} replace />;

  return <ModuleContainerLayout
    icon={ModuleIcon}
    title={catalog.module?.nome || "Modulo"}
    description={catalog.module?.descrizione || "Accedi alle aree disponibili in base alle tue autorizzazioni."}
    items={screens.map((screen) => ({ code: screen.codice, name: screen.nome, description: screen.descrizione, to: screen.percorso, onOpen: screen.provider === "progremes" ? () => requestProgremesWorkspaceWindow(screen.percorso) : undefined, state:{ workspaceMenuCode:location.state?.workspaceMenuCode || "",workspaceModuleCode:moduleCode }, icon:getModuleIcon(screen.icona,LayoutGrid) }))}
    loading={loading}
    loadingLabel="Caricamento aree disponibili..."
    error={error}
    onRetry={() => window.dispatchEvent(new CustomEvent("workspace:module-catalog-changed"))}
    ariaLabel="Aree del modulo"
    emptyDescription="Il modulo è attivo, ma non contiene aree visibili per questo utente."
  />;
}
