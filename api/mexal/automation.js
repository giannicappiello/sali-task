import productionActions from "../../server/production-actions-handler.js";
import { handleInventorySnapshot } from "../../server/progremes-inventory.js";

export default async function handler(req, res) {
  if(req.query?.route==='logistics-calendar') {
    const {default:calendar}=await import('../../server/logistics-calendar.js');
    return calendar(req,res);
  }
  if(req.query?.route==='anomalies-cron') {
    const {handleAnomalyCron}=await import('../../server/anomalies/worker.js');
    return handleAnomalyCron(req,res);
  }
  if(req.query?.route==='anomalies') {
    const {handleAnomalies}=await import('../../server/anomalies/handler.js');
    return handleAnomalies(req,res);
  }
  if(req.query?.route==='margin-reports') {
    const {handleMarginReports}=await import('../../server/reports/margin-handler.js');
    return handleMarginReports(req,res);
  }
  if (req.query?.route === 'activity-email') {
    const { handleActivityEmail } = await import('../../server/email/activity-email-handler.js');
    return handleActivityEmail(req, res);
  }
  if(req.query?.route==='commercial-reports') {
    const {handleCommercialReports}=await import('../../server/reports/commercial-handler.js');
    return handleCommercialReports(req,res);
  }
  if(req.query?.route==='order-preparation-completion') {
    const {default:completion}=await import('../../server/preparation-auto-completion.js');
    return completion(req,res);
  }
  if (req.query?.route === 'second-brain-online') {
    const {handleOnline}=await import('../../server/second-brain/online-handler.js');
    return handleOnline(req,res);
  }
  if (req.query?.route === 'second-brain') {
    try {
      const { handleSecondBrain } = await import('../../server/second-brain/handler.js');
      return res.status(200).json({ success: true, ...await handleSecondBrain(req) });
    } catch (error) {
      const status = Number(error.status || 500);
      return res.status(status >= 400 && status <= 599 ? status : 500).json({ success: false,
        error: status < 500 ? error.message : 'Second Brain non disponibile. Verificare il collegamento e il registro operazioni.' });
    }
  }
  if (req.query?.route === "order-preparation-sync") {
    const { default: synchronize } =
      await import("../../server/order-preparation-sync.js");
    return synchronize(req, res);
  }
  if (req.query?.route === "order-preparation") {
    const { default: preparation } =
      await import("../../server/order-preparation-handler.js");
    return preparation(req, res);
  }
  if (req.query?.route === "direct-product-sheets") {
    const { handleDirectProductSheets } =
      await import("../../server/direct-product-sheets.js");
    return handleDirectProductSheets(req, res);
  }
  if (req.query?.route === "club-supply-order") {
    const { handleClubSupply } =
      await import("../../server/club-supply-orders.js");
    return handleClubSupply(req, res);
  }
  if (req.query?.route === "oct-reconciliation") {
    const { handleOctReconciliation } =
      await import("../../server/workspacemes-oct-reconciliation.js");
    return handleOctReconciliation(req, res);
  }
  if (req.query?.route === "progremes-inventory-snapshot")
    return handleInventorySnapshot(req, res);
  if (
    req.query?.route === "production-actions" ||
    (!req.query?.route &&
      [
        "preparation_actions",
        "packaging_actions",
        "packaging_sheet",
        "batch_sheet",
      ].includes(req.body?.action))
  ) {
    return productionActions(req, res);
  }
  const { default: automation } =
    await import("../../server/mexal/automation-handler.js");
  return automation(req, res);
}
