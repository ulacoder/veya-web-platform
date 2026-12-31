import { useEffect, useState } from "react";
import { api } from "@/lib/api";

export type FoundPatient = { id: string; name: string; number: string; age: number | null };

/** Patients of the clinic whose name or number contains the typed text. */
export function usePatientSearch(text: string): FoundPatient[] {
  const [found, setFound] = useState<FoundPatient[]>([]);
  const query = text.trim();
  useEffect(() => {
    if (query.length < 2) { setFound([]); return; }
    let alive = true;
    const timer = setTimeout(() => { void api<{ patients: FoundPatient[] }>("GET", `/patients?q=${encodeURIComponent(query)}`).then(({ patients }) => { if (alive) setFound(patients); }, () => undefined); }, 250);
    return () => { alive = false; clearTimeout(timer); };
  }, [query]);
  return found;
}
