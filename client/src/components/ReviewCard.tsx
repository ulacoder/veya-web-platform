import { useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Choice } from "@/components/Field";
import { api } from "@/lib/api";
import type { Finding, Review, SavedReview } from "@/lib/clinicScans";
import { DISEASE_ORDER } from "@/lib/clinical";
import { errorText } from "@/lib/errors";
import { localeFor, useI18n } from "@/lib/i18n";
import { isMedic, useSession } from "@/lib/session";

const NAMES = { dr: "drName", glaucoma: "glaucomaName", cataract: "cataractName" } as const;
type Draft = Omit<Review, "basis" | "photoOk" | "dr" | "glaucoma" | "cataract"> & { basis: Review["basis"] | null; photoOk: boolean | null; dr: Finding | null; glaucoma: Finding | null; cataract: Finding | null };
const EMPTY: Draft = { basis: null, photoOk: null, dr: null, drGrade: null, glaucoma: null, cataract: null, comment: "" };

/** The doctor's own answer. Nothing is filled in beforehand: a ready "yes" would only repeat the AI. */
export function ReviewCard({ screeningId, reviews, onSaved }: { screeningId: string; reviews: SavedReview[]; onSaved: () => void }) {
  const { language, t } = useI18n();
  const { session } = useSession();
  const [form, setForm] = useState<Draft>(EMPTY);
  const [busy, setBusy] = useState(false);
  const set = (change: Partial<Draft>) => setForm((now) => ({ ...now, ...change }));
  const findings = (["yes", "no", "unsure"] as const).map((value) => ({ value, label: t(value) }));
  const complete = form.basis && form.photoOk !== null && DISEASE_ORDER.every((key) => form[key]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      await api("POST", `/screenings/${screeningId}/reviews`, { ...form, drGrade: form.dr === "yes" ? form.drGrade : null });
      toast.success(t("reviewSaved"));
      setForm(EMPTY);
      onSaved();
    } catch (error) { toast.error(errorText(error, t)); } finally { setBusy(false); }
  };

  return (
    <section className="panel review">
      <div className="panel__head"><h3>{t("reviewCardTitle")}</h3></div>
      <p className="panel__hint">{t("reviewCardHelp")}</p>
      {reviews.map((review) => (
        <div className="review__saved" key={review.id}>
          <strong>{review.reviewer}</strong><span>{new Date(review.at).toLocaleString(localeFor(language), { dateStyle: "medium", timeStyle: "short" })}, {t(`basis_${review.basis}`).toLowerCase()}</span>
          <p>{DISEASE_ORDER.map((key) => `${t(NAMES[key])}: ${t(review[key]).toLowerCase()}${key === "dr" && review.drGrade ? ` (${t("grade").toLowerCase()} ${review.drGrade})` : ""}`).join("; ")}{!review.photoOk && `; ${t("photoUsable").toLowerCase()} ${t("no").toLowerCase()}`}</p>
          {review.comment && <p>{review.comment}</p>}
        </div>
      ))}
      {isMedic(session) && (
        <form className="form" onSubmit={(event) => void save(event)}>
          <Choice label={t("reviewBasis")} value={form.basis} onChange={(basis) => set({ basis })} options={[{ value: "photo", label: t("basis_photo") }, { value: "exam", label: t("basis_exam") }]} />
          <Choice label={t("photoUsable")} value={form.photoOk === null ? null : form.photoOk ? "yes" : "no"} onChange={(value) => set({ photoOk: value === "yes" })} options={findings.slice(0, 2)} />
          <Choice label={t("drName")} value={form.dr} onChange={(dr) => set({ dr })} options={findings} />
          {form.dr === "yes" && <Choice label={t("drStage")} value={String(form.drGrade ?? "")} onChange={(value) => set({ drGrade: Number(value) || null })} options={[{ value: "", label: t("notStated") }, ...["1", "2", "3", "4"].map((value) => ({ value, label: value }))]} />}
          <Choice label={t("glaucomaName")} value={form.glaucoma} onChange={(glaucoma) => set({ glaucoma })} options={findings} />
          <Choice label={t("cataractName")} value={form.cataract} onChange={(cataract) => set({ cataract })} options={findings} />
          <label className="field"><span className="field__label">{t("comment")} <span className="field__opt">{t("optionalShort")}</span></span><textarea rows={2} maxLength={2000} value={form.comment} onChange={(event) => set({ comment: event.target.value })} /></label>
          <button className="btn btn--secondary btn--block" type="submit" disabled={busy || !complete}>{busy && <Loader2 size={18} className="spin" />}{t("reviewSave")}</button>
        </form>
      )}
    </section>
  );
}
