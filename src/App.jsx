import { lazy as reactLazy, Suspense } from "react";
import { loadModuleWithRecovery } from "./deployment-recovery.js";
import { waitForModuleRetry } from "./workspace-updates.js";
const lazy = importer => reactLazy(() => loadModuleWithRecovery(importer, waitForModuleRetry));
import { Navigate, Route, Routes, useLocation } from "react-router-dom";

import { AuthProvider } from "./contexts/AuthContext";
import ProtectedRoute from "./components/ProtectedRoute";
import Layout from "./components/Layout";
import OrdersDataPreloader from "./components/OrdersDataPreloader";
import SaveOutcomeNotice from "./components/SaveOutcomeNotice";
import GlobalWindowShortcuts from "./components/GlobalWindowShortcuts";
import GlobalSearchKeyboard from "./components/GlobalSearchKeyboard";
import GlobalTableColumnControls from "./components/GlobalTableColumnControls";
import BrandedDialogProvider from "./components/BrandedDialogProvider";
import NotificationManager from "./components/NotificationManager";
import ProductionEntry from "./components/ProductionEntry";
import WorkspaceAccessGuard from "./components/WorkspaceAccessGuard";
import MarginReportDelivery from "./pages/Settings/MarginReportDelivery";
import SettingsAccessGuard from "./components/SettingsAccessGuard";
import HrAttendanceProvider from "./modules/hr/HrAttendanceProvider";

import Login from "./pages/Login/Login";

const Home = lazy(() => import("./pages/Home/Home"));
const HrModule = lazy(() => import("./modules/hr/HrModule"));
const PriorityRevision = lazy(() => import("./pages/Production/PriorityRevision"));
const PlanningLifecycle = lazy(() => import("./pages/Production/PlanningLifecycle"));
const ActivitiesModule = lazy(() => import("./pages/Activities/ActivitiesModule"));
const Agenda = lazy(() => import("./pages/Agenda/Agenda"));
const Products = lazy(() => import("./pages/Products/Products"));
const WarehouseDashboard = lazy(() => import("./pages/Warehouse/WarehouseDashboard"));
const Anomalies = lazy(() => import("./pages/Anomalies/Anomalies"));
const OrderPreparation = lazy(() => import("./pages/Warehouse/OrderPreparation"));
const LogisticsCalendar = lazy(() => import("./pages/Warehouse/LogisticsCalendar.jsx"));
const LogisticsPublicBooking = lazy(() => import("./pages/Warehouse/LogisticsPublicBooking.jsx"));
const Documentation = lazy(() => import("./pages/Documentation/Documentation"));
const ProductSpecificationPage = lazy(() => import("./pages/Documentation/ProductSpecificationPage"));
const PrivateDocuments = lazy(() => import("./pages/Documentation/PrivateDocuments"));
const ManualiUso = lazy(() => import("./pages/Documentation/ManualiUso"));
const Messages = lazy(() => import("./pages/Messages/Messages"));
const Team = lazy(() => import("./pages/Team/Team"));
const Calendar = lazy(() => import("./pages/Calendar/Calendar"));
const Settings = lazy(() => import("./pages/Settings/Settings"));
const GeolocationSettings = lazy(() => import("./pages/Settings/GeolocationSettings"));
const OtherSettings = lazy(() => import("./pages/Settings/OtherSettings"));
const SettingsHub = lazy(() => import("./pages/Settings/SettingsHub"));
const AccessUsers = lazy(() => import("./pages/Settings/AccessUsers"));
const AccessRules = lazy(() => import("./pages/Settings/AccessRules"));
const AccessCheck = lazy(() => import("./pages/Settings/AccessCheck"));
const MexalDiagnostics = lazy(() => import("./pages/Settings/MexalDiagnostics"));
const NotificationSettings = lazy(() => import("./pages/Settings/NotificationSettings"));
const ModuleManagement = lazy(() => import("./pages/Settings/ModuleManagement"));
const MenuManagement = lazy(() => import("./pages/Settings/MenuManagement"));
const ScreenBuilder = lazy(() => import("./pages/Settings/ScreenBuilder"));
const ConfigurableWorkspaceScreen = lazy(() => import("./pages/Settings/ConfigurableWorkspaceScreen"));
const WorkspaceMenuContainer = lazy(() => import("./pages/Modules/WorkspaceMenuContainer"));
const AISettings = lazy(() => import("./pages/Settings/AISettings"));
const CommercialReportDelivery = lazy(() => import("./pages/Settings/CommercialReportDelivery"));
const DigitalConnectionsSettings = lazy(() => import("./pages/Settings/DigitalConnectionsSettings"));
const CompanyLetterheads = lazy(() => import("./pages/Settings/CompanyLetterheads"));
const Notifications = lazy(() => import("./pages/Notifications/Notifications"));
const AIAssistant = lazy(() => import("./pages/AIAssistant/AIAssistant"));
const Production = lazy(() => import("./pages/Production/Production"));
const ProductionCostConfiguration = lazy(() => import("./features/production-costs/ProductionCostConfiguration"));
const PrivateProductionCostReports = lazy(() => import("./features/production-costs/PrivateProductionCostReports"));
const ProductionEstimates = lazy(() => import("./features/production-costs/ProductionEstimates"));
const ProductionCostReports = lazy(() => import("./features/production-costs/ProductionCostReports"));
const WorkspaceModuleContainer = lazy(() => import("./pages/Modules/WorkspaceModuleContainer"));
const ProgreMesLaunch = lazy(() => import("./pages/ProgreMes/ProgreMesLaunch"));
const CrmModule = lazy(() => import("./modules/crm/CrmModule"));

const PharmacyModule = lazy(() =>
  import("./modules/pharmacy/PharmacyModule")
);

const OrdersModule = lazy(() =>
  import("./modules/orders/OrdersModule")
);

const IntegrationsModule = lazy(() =>
  import("./modules/integrations/IntegrationsModule")
);
const AnalyticsModule = lazy(() =>
  import("./modules/analytics/AnalyticsModule")
);

import "./styles/App.css";
import "./styles/settings-menu-groups.css";

function Loader() {
  return (
    <div
      style={{
        display: "flex",
        justifyContent: "center",
        alignItems: "center",
        minHeight: "300px",
        fontSize: "18px",
      }}
    >
      Caricamento modulo...
    </div>
  );
}

function LegacyOrderPreparationRedirect() {
  const { search } = useLocation();
  return <Navigate to={{ pathname: "/logistica/allestisci-ordini", search }} replace />;
}

function App() {
  return (
    <AuthProvider>
      <HrAttendanceProvider>
      <BrandedDialogProvider />
      <SaveOutcomeNotice />
      <OrdersDataPreloader />
      <GlobalWindowShortcuts />
      <GlobalTableColumnControls />
      <GlobalSearchKeyboard />
      <NotificationManager />
      <Suspense fallback={<Loader />}>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/prenota-carico-scarico" element={<LogisticsPublicBooking />} />

          <Route element={<ProtectedRoute />}>
            <Route path="/" element={<Layout />}>
              <Route index element={<Navigate to="/home" replace />} />

              <Route path="home" element={<Home />} />
              <Route path="hr" element={<WorkspaceAccessGuard moduleCode="hr"><HrModule key="hr" /></WorkspaceAccessGuard>} />
              <Route path="settings/geolocation" element={<WorkspaceAccessGuard screenCode="impostazioni.geolocalizzazione"><GeolocationSettings /></WorkspaceAccessGuard>} />
              <Route path="settings/other" element={<WorkspaceAccessGuard screenCode="impostazioni.altre"><OtherSettings /></WorkspaceAccessGuard>} />
              <Route path="settings/hr" element={<SettingsAccessGuard screenCode="impostazioni.hr"><HrModule key="hr-config" configuration /></SettingsAccessGuard>} />
              <Route path="revisione-priorita-produzione" element={<WorkspaceAccessGuard screenCode="produzione.revisione_priorita"><PriorityRevision /></WorkspaceAccessGuard>} />
              <Route path="versioni-piano-produzione" element={<WorkspaceAccessGuard screenCode="produzione.versioni_piano"><PlanningLifecycle /></WorkspaceAccessGuard>} />
              <Route path="rilascio-odl" element={<WorkspaceAccessGuard screenCode="produzione.rilascio_odl"><PlanningLifecycle release /></WorkspaceAccessGuard>} />
              <Route path="settings/costi-produzione" element={<WorkspaceAccessGuard screenCode="produzione.configurazione_costi"><ProductionCostConfiguration /></WorkspaceAccessGuard>} />
              <Route path="consuntivi-produzioni-private" element={<WorkspaceAccessGuard screenCode="produzione.consuntivi_private"><PrivateProductionCostReports /></WorkspaceAccessGuard>} />
              <Route path="preventivi-produzioni" element={<WorkspaceAccessGuard screenCode="produzione.preventivi"><ProductionEstimates /></WorkspaceAccessGuard>} />
              <Route path="consuntivi-produzioni" element={<WorkspaceAccessGuard screenCode="produzione.consuntivi"><ProductionCostReports /></WorkspaceAccessGuard>} />
              <Route path="activities/*" element={<ActivitiesModule />} />
              <Route path="dashboard" element={<Navigate to="/activities/dashboard" replace />} />
              <Route path="agenda" element={<Agenda />} />
              <Route path="reminders" element={<Navigate to="/activities/reminders" replace />} />
              <Route path="tasks" element={<Navigate to="/activities/tasks" replace />} />
              <Route path="projects" element={<Navigate to="/activities/projects" replace />} />
              <Route path="products" element={<WorkspaceAccessGuard moduleCode="prodotti"><Products /></WorkspaceAccessGuard>} />
              <Route path="magazzino" element={<Navigate to="/magazzino-dashboard" replace />} />
              <Route path="logistica/allestisci-ordini" element={<WorkspaceAccessGuard moduleCode="allestisci_ordini" screenCode="magazzino.allestisci_ordini"><OrderPreparation /></WorkspaceAccessGuard>} />
              <Route path="logistica/calendario-carico-scarico" element={<WorkspaceAccessGuard screenCode="logistica.calendario"><LogisticsCalendar /></WorkspaceAccessGuard>} />
              <Route path="magazzino/allestisci-ordini" element={<LegacyOrderPreparationRedirect />} />
              <Route path="magazzino-dashboard" element={<WorkspaceAccessGuard moduleCode="magazzino" screenCode="magazzino"><WarehouseDashboard /></WorkspaceAccessGuard>} />
              <Route path="anomalie/:id?" element={<WorkspaceAccessGuard moduleCode="anomalie" screenCode="anomalie.registro"><Anomalies /></WorkspaceAccessGuard>} />
              <Route path="documentation" element={<WorkspaceAccessGuard moduleCode="documenti"><Documentation /></WorkspaceAccessGuard>} />
              <Route path="documentation/specification/:articleCode" element={<WorkspaceAccessGuard moduleCode="progremes_formule"><ProductSpecificationPage /></WorkspaceAccessGuard>} />
              <Route path="documentation/private" element={<WorkspaceAccessGuard moduleCode="progremes_formule"><PrivateDocuments /></WorkspaceAccessGuard>} />
              <Route path="manuali-uso" element={<WorkspaceAccessGuard moduleCode="manuali_uso"><ManualiUso /></WorkspaceAccessGuard>} />
              <Route path="messages" element={<Messages />} />
              <Route path="team" element={<WorkspaceAccessGuard moduleCode="team"><Team /></WorkspaceAccessGuard>} />
              <Route path="calendar" element={<Calendar />} />
              <Route path="reports" element={<Navigate to="/analisi-dati/attivita" replace />} />
              <Route path="analysis-data" element={<Navigate to="/analisi-dati/attivita" replace />} />
              <Route path="analisi-dati/*" element={<AnalyticsModule />} />
              <Route path="settings" element={<SettingsAccessGuard><SettingsHub /></SettingsAccessGuard>} />
              <Route path="settings/users" element={<SettingsAccessGuard adminOnly><AccessUsers /></SettingsAccessGuard>} />
              <Route path="settings/access-rules" element={<SettingsAccessGuard adminOnly><AccessRules /></SettingsAccessGuard>} />
              <Route path="settings/access-check" element={<SettingsAccessGuard adminOnly><AccessCheck /></SettingsAccessGuard>} />
              <Route path="settings/team" element={<Navigate to="/settings/users" replace />} />
              <Route path="settings/organization" element={<Navigate to="/settings/access-rules" replace />} />
              <Route path="settings/projects" element={<SettingsAccessGuard any={["settings.manage"]}><Settings section="projects" /></SettingsAccessGuard>} />
              <Route path="settings/mexal-diagnostics" element={<SettingsAccessGuard any={["settings.manage"]}><MexalDiagnostics /></SettingsAccessGuard>} />
              <Route path="settings/notifications" element={<NotificationSettings />} />
              <Route path="settings/modules" element={<SettingsAccessGuard adminOnly><ModuleManagement /></SettingsAccessGuard>} />
              <Route path="settings/menu" element={<SettingsAccessGuard adminOnly><MenuManagement /></SettingsAccessGuard>} />
              <Route path="settings/layout-builder/:targetType/:targetCode" element={<SettingsAccessGuard adminOnly><ScreenBuilder /></SettingsAccessGuard>} />
              <Route path="settings/ai" element={<SettingsAccessGuard any={["settings.manage"]}><AISettings /></SettingsAccessGuard>} />
              <Route path="settings/margin-reports" element={<SettingsAccessGuard adminOnly><MarginReportDelivery /></SettingsAccessGuard>} />
              <Route path="settings/commercial-reports" element={<SettingsAccessGuard adminOnly><CommercialReportDelivery /></SettingsAccessGuard>} />
              <Route path="settings/company-letterheads" element={<SettingsAccessGuard any={["settings.manage"]}><CompanyLetterheads /></SettingsAccessGuard>} />
              <Route path="settings/crm-digital" element={<SettingsAccessGuard adminOnly><DigitalConnectionsSettings /></SettingsAccessGuard>} />
              <Route path="notifications" element={<Notifications />} />
              <Route path="assistente-ai" element={<WorkspaceAccessGuard moduleCode="assistente_ai"><AIAssistant /></WorkspaceAccessGuard>} />
              <Route path="produzione/*" element={<ProductionEntry><Production /></ProductionEntry>} />
              <Route path="moduli/:moduleCode" element={<WorkspaceModuleContainer />} />
              <Route path="menu/:menuCode" element={<WorkspaceMenuContainer />} />
              <Route path="workspace/schermate/:screenCode" element={<ConfigurableWorkspaceScreen />} />
              <Route path="progremes/accesso" element={<WorkspaceAccessGuard moduleCode="progremes"><ProgreMesLaunch /></WorkspaceAccessGuard>} />
              <Route path="progremes" element={<Navigate to="/home" replace />} />
              <Route path="farmacie/*" element={<WorkspaceAccessGuard moduleCode="beauty_days"><PharmacyModule /></WorkspaceAccessGuard>} />
              <Route path="ordini/*" element={<Navigate to="/ordini-prof" replace />} />
              <Route path="ordini-prof/*" element={<WorkspaceAccessGuard moduleCode="ordini_pr"><OrdersModule moduleCode="prof" title="Ordini PR" basePath="/ordini-prof" /></WorkspaceAccessGuard>} />
              <Route path="ordini-ph/*" element={<WorkspaceAccessGuard moduleCode="ordini_ph"><OrdersModule moduleCode="ph" title="Ordini PH" basePath="/ordini-ph" /></WorkspaceAccessGuard>} />
              <Route path="ordini-private/*" element={<WorkspaceAccessGuard moduleCode="ordini_private"><OrdersModule moduleCode="private" title="OrdiniPrivate" basePath="/ordini-private" /></WorkspaceAccessGuard>} />
              <Route path="integrations/*" element={<IntegrationsModule />} />
              <Route path="crm/*" element={<CrmModule />} />
            </Route>
          </Route>

          <Route path="*" element={<Navigate to="/home" replace />} />
        </Routes>
      </Suspense>
      </HrAttendanceProvider>
    </AuthProvider>
  );
}

export default App;
