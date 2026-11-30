import { Navigate } from "react-router-dom";
import { useAuth } from "../contexts/AuthContext";

export default function SettingsAccessGuard({ any = ["settings.manage", "users.manage"], adminOnly = false, screenCode = null, children }) {
  const { hasPermission, isAdminUser, canUseScreen } = useAuth();
  const allowed = isAdminUser || (!adminOnly && (screenCode ? canUseScreen(screenCode, "lettura") : any.some((permission) => hasPermission(permission))));
  return allowed ? children : <Navigate to="/home" replace />;
}
