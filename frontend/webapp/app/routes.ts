import { type RouteConfig, route } from "@react-router/dev/routes";

export default [
  route("login", "routes/login.tsx"),
  route("signup", "routes/signup.tsx"),
  route("verify-phone", "routes/verify-phone.tsx"),
] satisfies RouteConfig;
