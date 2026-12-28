import { supabase } from "../../../lib/supabaseClient.js";
import { postOrderJson } from "./orderApiRequest.js";

export function requestMyPharmaDetails(body) {
  return postOrderJson("/api/mexal/orders/mypharma-details", body, { supabase });
}
