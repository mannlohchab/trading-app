// "/" normally belongs to a landing site (a separate Next.js app served in front of this
// one). When this app is opened on its own, "/" just sends people to the right place.
import { Navigate } from "react-router";
import { AuthLoading } from "../components/AuthShell";
import { authRedirect, useAuth } from "../lib/auth";

export default function Index() {
  const { user, ready } = useAuth();
  if (!ready) return <AuthLoading />;
  return <Navigate to={authRedirect(user) ?? "/home"} replace />;
}
