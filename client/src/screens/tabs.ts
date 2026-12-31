import { History, House, ScanEye, Settings2, UserRound, type LucideIcon } from "lucide-react";

export type TabKey = "dashboard" | "analysis" | "history" | "settings" | "profile";

export const navItems: { key: TabKey; icon: LucideIcon; label: string }[] = [
  { key: "dashboard", icon: House, label: "main" },
  { key: "analysis", icon: ScanEye, label: "analysis" },
  { key: "history", icon: History, label: "history" },
  { key: "settings", icon: Settings2, label: "settings" },
  { key: "profile", icon: UserRound, label: "profile" },
];
