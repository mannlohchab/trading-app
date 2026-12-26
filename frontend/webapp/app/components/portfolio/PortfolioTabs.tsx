import { useNavigate } from "react-router";
import { Segmented } from "../shell/Page";

/** The switch between the two portfolio pages, like Replay / Strategy lab on Backtest. */
export function PortfolioTabs({ value }: { value: "overview" | "analytics" }) {
  const navigate = useNavigate();
  return (
    <Segmented
      label="Portfolio section"
      value={value}
      options={[
        { id: "overview", label: "Overview" },
        { id: "analytics", label: "Analytics" },
      ]}
      onChange={(next) => next !== value && navigate(next === "analytics" ? "/portfolio/analytics" : "/portfolio", { viewTransition: true })}
    />
  );
}
