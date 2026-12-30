// TradingGurukul AI mark: the Winkfold Bloom "Chuckle" avatar, pinned so every chat surface
// shows the same face (the Mono style has its own, AiMark). Size comes from Tailwind classes (size-6, size-9, …), matching AuroraOrb.
import { BloomAvatar } from "@winkfold/avatars/bloom";
import { useStyle } from "../../lib/theme";
import { AiMark } from "./AiMark";

export function AiAvatar({ className = "size-6" }: { className?: string }) {
  if (useStyle() === "mono") return <AiMark className={className} />;
  return (
    <BloomAvatar
      avatar="bloom/chuckle"
      shape="circle"
      size="100%"
      motion="auto"
      title={false}
      aria-hidden
      className={`inline-block shrink-0 ${className}`}
    />
  );
}
