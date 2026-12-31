import { Building2, History, House, ScanEye, Settings2, UserRound, type LucideIcon } from "lucide-react";

export type TabKey = "dashboard" | "analysis" | "history" | "settings" | "profile" | "clinic";

export const navItems: { key: TabKey; icon: LucideIcon; label: string }[] = [
  { key: "dashboard", icon: House, label: "main" },
  { key: "analysis", icon: ScanEye, label: "analysis" },
  { key: "history", icon: History, label: "history" },
  { key: "settings", icon: Settings2, label: "settings" },
  { key: "profile", icon: UserRound, label: "profile" },
];
/** Only for administrators: in the side menu on a computer, on the profile screen on a phone. */
export const clinicItem: (typeof navItems)[number] = { key: "clinic", icon: Building2, label: "clinicTitle" };
