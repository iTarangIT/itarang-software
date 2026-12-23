import Link from "next/link";

const TABS = [
  { key: "targets", label: "Targets", path: "/trontek/targets" },
  { key: "report", label: "Performance report", path: "/trontek/targets/report" },
] as const;

export default function TargetTabs({ active }: { active: (typeof TABS)[number]["key"] }) {
  return (
    <nav aria-label="Targets" className="flex gap-6 border-b border-slate-200 text-sm font-semibold">
      {TABS.map((t) => (
        <Link
          key={t.key}
          href={t.path}
          aria-current={t.key === active ? "page" : undefined}
          className={`-mb-px border-b-2 pb-2 ${t.key === active ? "border-[#0047AB] text-[#0047AB]" : "border-transparent text-slate-500 hover:text-slate-800"}`}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
