import { useEffect, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from "react";
import { AlertCircle, ArrowLeft, Check, ChevronRight, CloudOff, FileText, ImageUp, Info, Loader2, Plus, RotateCcw, ScanEye, ShieldCheck, Upload } from "lucide-react";
import { toast } from "sonner";
import { FundusArt } from "@/components/FundusArt";
import { usePatientSearch, type FoundPatient } from "@/hooks/usePatientSearch";
import { isTouchDevice } from "@/hooks/useTyping";
import { api } from "@/lib/api";
import { watchScreening, type Progress } from "@/lib/clinicAnalysis";
import { isHighRisk, readAnswer, scoreText, type Answer, type PhotoProblem } from "@/lib/clinical";
import { fromServer, openScreening } from "@/lib/clinicScans";
import { readDevice } from "@/lib/devices";
import { holdDraft, removeDraft, saveDraft, type Draft } from "@/lib/draft";
import { readInferenceEndpoint, withLanguage } from "@/lib/endpoint";
import { errorText } from "@/lib/errors";
import { mergeFrames } from "@/lib/frames";
import { useI18n } from "@/lib/i18n";
import { inspectImage, shrinkForUpload, validateImageFile, type ImageCheck } from "@/lib/image";
import { requestPrediction, ServerError, TimeoutError } from "@/lib/inference";
import { putWaiting, removeWaiting } from "@/lib/outbox";
import { profileInitials } from "@/lib/profiles";
import { notifyHistory, saveScan, type Patient } from "@/lib/scans";
import { useSession } from "@/lib/session";
import { uid } from "@/lib/storage";
import { extractBestFrames, isVideoFile, MAX_VIDEO_BYTES, type VideoFrame } from "@/lib/video";
import { HiddenResult, Results } from "@/screens/Results";

function Stepper({ step }: { step: number }) {
  const { t } = useI18n();
  const names = [t("stepNamePatient"), t("stepNameImage"), t("stepNameReview"), t("stepNameResult")];
  return (
    <ol className="stepper">
      {names.map((name, index) => {
        const n = index + 1;
        const state = n < step ? "is-done" : n === step ? "is-current" : "";
        return <li key={name} className={state} aria-current={n === step ? "step" : undefined}><span className="stepper__n">{n < step ? <Check size={14} strokeWidth={3} /> : n}</span><span className="stepper__label">{name}</span></li>;
      })}
    </ol>
  );
}

const EMPTY_FORM = { name: "", age: "", id: "", notes: "" };
const hasIin = (...values: string[]) => values.some((value) => /(?<!\d)\d{12}(?!\d)/.test(value));

export type AnalysisStatus = "idle" | "busy" | "attention" | "done"; // "attention": failed, unreadable or not saved

const patientLabel = ({ name, number }: FoundPatient) => `${name}, ${number}`;

/** Stays mounted while the user looks at other screens: unmounting it would cancel the request to the AI. */
export function Analysis({ active, draft, onStatus, onBack, onOpenHistory }: { active: boolean; draft: Draft | null; onStatus: (status: AnalysisStatus) => void; onBack: () => void; onOpenHistory: () => void }) {
  const { language, t } = useI18n();
  const { session } = useSession();
  const clinic = session.mode === "clinic" ? session : null;
  const [step, setStep] = useState(1);
  const [eye, setEye] = useState<"OS" | "OD">("OS");
  const [dragActive, setDragActive] = useState(false);
  const [fileName, setFileName] = useState("");
  const [fileUrl, setFileUrl] = useState("");
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [imageCheck, setImageCheck] = useState<ImageCheck | null>(null);
  const [videoFrames, setVideoFrames] = useState<{ frames: VideoFrame[]; duration: number } | null>(null);
  const [extracting, setExtracting] = useState<number | null>(null);
  // times (s) of the video frames the user picked for the AI; each frame takes ~50 s on the server
  const [pickedFrames, setPickedFrames] = useState<number[]>([]);
  const togglePicked = (time: number) => setPickedFrames((prev) => prev.includes(time) ? (prev.length > 1 ? prev.filter((x) => x !== time) : prev) : [...prev, time]);
  const [frameProgress, setFrameProgress] = useState<{ i: number; n: number } | null>(null);
  const [scanning, setScanning] = useState(false);
  const [slowHint, setSlowHint] = useState(false);
  const [scanError, setScanError] = useState("");
  const [unreadable, setUnreadable] = useState(false);
  const [savedScan, setSavedScan] = useState<Patient | null>(null);
  const [unsaved, setUnsaved] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [patientId, setPatientId] = useState(""); // of a patient the clinic already knows
  const [formError, setFormError] = useState("");
  const [progress, setProgress] = useState<Progress | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  // The main button of the next step appears exactly where the last one was: the second tap of a double tap is not meant for it.
  const movedAt = useRef(-Infinity);
  const goTo = (next: number) => { movedAt.current = performance.now(); setStep(next); };
  const isDoubleTap = () => performance.now() - movedAt.current < 500;

  const activeRef = useRef(active);
  activeRef.current = active;
  const recordId = useRef(draft?.recordId ?? "");
  const failedId = useRef(""); // a screening the AI gave no answer to: the photo is on the server already
  const fileRun = useRef(0); // a photo chosen while a video is still being read must not be replaced by that video
  const unsavedRef = useRef<{ scan: Patient; owner: string } | null>(null);

  // In a clinic the server goes on by itself, so nothing is lost when the next patient comes.
  const status: AnalysisStatus = clinic ? "idle" : scanning ? "busy" : step === 4 ? (unsaved ? "attention" : "done") : step === 3 && scanError ? "attention" : "idle";
  useEffect(() => { onStatus(status); }, [status, onStatus]);
  useEffect(() => () => abortRef.current?.abort(), []);
  // A screening that did not fit into the storage is saved as soon as the user frees some space.
  useEffect(() => {
    const retry = () => {
      const waiting = unsavedRef.current;
      if (!waiting) return;
      unsavedRef.current = null; // saving announces a history change too
      if (saveScan(waiting.scan, waiting.owner) === "failed") { unsavedRef.current = waiting; return; }
      if (waiting.scan.recordId) void removeDraft(waiting.scan.recordId);
      setUnsaved(false);
      toast.success(`${waiting.scan.name}: ${t("savedToHistory")}`);
    };
    window.addEventListener("veya-history-updated", retry);
    return () => window.removeEventListener("veya-history-updated", retry);
  }, [t]);
  useEffect(() => () => { if (fileUrl) URL.revokeObjectURL(fileUrl); }, [fileUrl]);
  useEffect(() => { if (activeRef.current) window.scrollTo({ top: 0 }); }, [step]);

  const beginInClinic = async () => {
    if (!clinic || !uploadedFile || !imageCheck || scanning) return;
    const frames = (videoFrames?.frames ?? []).filter((frame) => pickedFrames.includes(frame.time));
    const id = failedId.current || uid();
    const name = form.name.trim() || t("unnamedPatient");
    const number = form.id.trim();
    setScanning(true);
    setScanError("");
    setUnreadable(false);
    const controller = new AbortController();
    abortRef.current = controller;
    recordId.current = id;
    try {
      if (failedId.current) await api("POST", `/screenings/${id}/analyse`);
      else await putWaiting({
        id, userId: clinic.id, clinicId: clinic.clinicId,
        body: { patient: { id: patientId || uid(), name, number: number || undefined }, eye, age: form.age && Number(form.age) <= 130 ? Number(form.age) : undefined, notes: form.notes.trim(), language, takenAt: new Date().toISOString(), consent: true, deviceId: readDevice(clinic.clinicId) },
        photos: frames.length ? frames : [{ file: uploadedFile, preview: imageCheck.preview }],
      });
      notifyHistory();
      const answer = await watchScreening(id, clinic, controller.signal, setProgress);
      recordId.current = "";
      failedId.current = answer.status === "failed" ? id : "";
      notifyHistory();
      setPatientId(answer.patient.id);
      if (number && answer.patient.number !== number) toast.warning(t("numberTaken").replace("{old}", number).replace("{name}", name).replace("{number}", answer.patient.number), { duration: 20_000 });
      if (answer.status === "unreadable") { setUnreadable(true); setScanError(`${t(`unreadable_${answer.problem ?? "other"}`)} ${t("retakeAdvice")}`); return; }
      if (answer.status === "failed") { setScanError(t("failedHelp")); return; }
      if (!activeRef.current) toast.success(`${name}: ${t("savedToHistory")}`);
      setSavedScan(fromServer(answer));
      setStep(4);
    } catch (error) {
      if (controller.signal.aborted) return;
      recordId.current = "";
      void removeWaiting(id).then(notifyHistory); // the server refused it; the photo is still on this screen
      setScanError(errorText(error, t));
    } finally {
      if (abortRef.current === controller) { abortRef.current = null; setScanning(false); setProgress(null); }
    }
  };

  const beginInBrowser = async () => {
    const file = uploadedFile; const check = imageCheck; const owner = session.id;
    if (!file || scanning) return;
    setScanning(true);
    setScanError("");
    setUnreadable(false);
    setSlowHint(false);
    const controller = new AbortController();
    abortRef.current = controller;
    const slowTimer = window.setTimeout(() => setSlowHint(true), 8000);
    const frames = (videoFrames?.frames ?? []).filter((f) => pickedFrames.includes(f.time));
    const started = performance.now();
    // Kept until the answer is saved, so that a page reload can continue the analysis.
    recordId.current ||= `local-${uid()}`;
    const id = recordId.current;
    const release = holdDraft(id);
    const drafted = saveDraft({ recordId: id, owner, savedAt: Date.now(), form, eye, fileName, file, video: videoFrames ? { ...videoFrames, picked: pickedFrames } : undefined });
    const forgetDraft = () => { void drafted.then(() => removeDraft(id)); };
    const predict = async (upload: File) => {
      const answer = readAnswer(await requestPrediction(withLanguage(readInferenceEndpoint(), language), upload, { signal: controller.signal }));
      if (!answer) throw new Error(t("invalidResponse"));
      return answer;
    };
    const fail = (message: string) => { forgetDraft(); setScanError(message); if (!activeRef.current) toast.error(message); };
    try {
      let answer: Answer | null = null;
      let problem: PhotoProblem | null = null;
      let videoSummary: Patient["video"];
      let shownPreview = check?.preview;
      if (frames.length) {
        // Video: every chosen frame goes to the AI (one at a time — the server is small), then the frame whose
        // answer is closest to the median of all frames becomes the report, so one blurry frame cannot decide.
        const results: Array<{ answer: Answer; frame: VideoFrame }> = [];
        let lastError: unknown = null;
        for (let i = 0; i < frames.length; i++) {
          const frame = frames[i];
          setFrameProgress({ i: i + 1, n: frames.length });
          try {
            const seen = await predict(frame.file);
            if ("unreadable" in seen) problem ??= seen.unreadable; else results.push({ answer: seen, frame });
          } catch (error) {
            if (controller.signal.aborted) throw error;
            lastError = error;
            if (error instanceof TypeError || error instanceof TimeoutError) break; // the server is gone: do not wait for it once per frame
          }
        }
        if (results.length) {
          const merged = mergeFrames(results.map((item) => item.answer));
          answer = merged.answer;
          shownPreview = results[merged.index].frame.preview;
          videoSummary = { frames: results.length, agreement: merged.agreement, raised: merged.raised };
        } else if (lastError || !problem) throw lastError ?? new Error(t("invalidResponse"));
      } else {
        const seen = await predict(file);
        if ("unreadable" in seen) problem = seen.unreadable; else answer = seen;
      }
      if (controller.signal.aborted) throw new DOMException("cancelled", "AbortError");
      if (!answer) {
        setUnreadable(true);
        fail(`${t(`unreadable_${problem ?? "other"}`)} ${t("retakeAdvice")}`);
        return;
      }
      const inference = answer.result;
      const latencyMs = Math.round(performance.now() - started);
      const highRisk = isHighRisk(inference);
      const now = new Date();
      const name = form.name.trim() || t("unnamedPatient");
      const scan: Patient = {
        recordId: id,
        name,
        id: form.id.trim() || `VE-${now.getTime().toString().slice(-5)}`,
        date: now.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
        time: now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        scannedAt: now.toISOString(),
        risk: highRisk ? "High risk" : "Normal",
        score: scoreText({ score: "—", result: inference }),
        eye,
        initials: profileInitials(name),
        thumb: highRisk ? "fundus-amber" : "fundus-coral",
        source: "live",
        age: form.age.trim(),
        notes: form.notes.trim(),
        image: shownPreview,
        result: inference,
        explanation: answer.explanation,
        recommendations: answer.recommendations,
        latencyMs,
        video: videoSummary,
        retake: answer.retake || undefined,
      };
      const outcome = saveScan(scan, owner);
      if (outcome === "failed") {
        unsavedRef.current = { scan, owner };
        setUnsaved(true);
        toast.error(t("notSaved"), { duration: 20_000 });
      } else {
        forgetDraft();
        if (outcome === "trimmed") toast.warning(t("storageFull"));
        if (!activeRef.current) toast.success(`${name}: ${t("savedToHistory")}`);
      }
      recordId.current = "";
      setSavedScan(scan);
      setStep(4);
    } catch (error) {
      if (controller.signal.aborted) {
        if (recordId.current !== id) forgetDraft(); // cancelled by the user; after a logout the analysis may continue later
        return;
      }
      const message = error instanceof TimeoutError ? t("timeout") : error instanceof ServerError ? `${t("serverError")} (HTTP ${error.status}).` : error instanceof TypeError ? t("networkError") : error instanceof SyntaxError ? t("invalidResponse") : error instanceof Error ? error.message : t("networkError");
      fail(`${message} ${t("tryAgainKept")}`);
    } finally {
      window.clearTimeout(slowTimer);
      release();
      if (abortRef.current === controller) abortRef.current = null;
      setScanning(false);
      setSlowHint(false);
      setFrameProgress(null);
    }
  };

  const beginScan = clinic ? beginInClinic : beginInBrowser;
  /** Comparison mode: the doctor has written down the finding, now the server shows what the AI said. */
  const showAnswer = async () => {
    notifyHistory();
    try { setSavedScan(fromServer(await openScreening(savedScan!.recordId!))); } catch (error) { toast.error(errorText(error, t)); }
  };

  // Continue the analysis that a page reload interrupted.
  const [resume, setResume] = useState(false);
  useEffect(() => {
    if (!draft) return;
    let alive = true;
    void inspectImage(draft.file).then((check) => {
      if (!alive) return;
      setForm(draft.form); setEye(draft.eye); setFileName(draft.fileName); setFileUrl(URL.createObjectURL(draft.file)); setUploadedFile(draft.file); setImageCheck(check);
      if (draft.video) { setVideoFrames({ frames: draft.video.frames, duration: draft.video.duration }); setPickedFrames(draft.video.picked); }
      setStep(3);
      setResume(true);
    }, () => void removeDraft(draft.recordId));
    return () => { alive = false; };
  }, [draft]);
  useEffect(() => { if (resume) { setResume(false); void beginScan(); } }, [resume]); // beginScan needs the restored state

  const handleFile = async (file?: File) => {
    if (fileInput.current) fileInput.current.value = "";
    if (!file) return;
    const run = ++fileRun.current;
    failedId.current = "";
    movedAt.current = -Infinity;
    if (isVideoFile(file)) {
      if (file.size > MAX_VIDEO_BYTES) { setScanError(t("videoTooLarge")); return; }
      setScanError("");
      setExtracting(0);
      try {
        const result = await extractBestFrames(file, { onProgress: (share) => { if (run === fileRun.current) setExtracting(Math.round(share * 100)); } });
        const best = result.frames[0];
        const check = await inspectImage(best.file);
        if (run !== fileRun.current) return;
        setUnreadable(false);
        setFileName(file.name);
        setFileUrl(URL.createObjectURL(best.file));
        setUploadedFile(best.file);
        setImageCheck(check);
        setVideoFrames({ frames: result.frames, duration: result.duration });
        setPickedFrames(result.frames.slice(0, 3).map((f) => f.time)); // the 3 sharpest by default
        setStep(3);
      } catch (error) {
        if (run === fileRun.current) setScanError(t(error instanceof Error && error.message === "noRetina" ? "videoNoRetina" : "videoUnreadable"));
      } finally {
        if (run === fileRun.current) setExtracting(null);
      }
      return;
    }
    setExtracting(null);
    const invalid = validateImageFile(file);
    if (invalid) { setScanError(t(invalid === "tooLarge" ? "fileTooLarge" : "fileNotImage")); return; }
    let check: ImageCheck;
    try { check = await inspectImage(file); } catch { setScanError(t("fileUnreadable")); return; }
    const upload = await shrinkForUpload(file);
    if (run !== fileRun.current) return;
    setVideoFrames(null);
    setUnreadable(false);
    setScanError("");
    setFileName(file.name);
    setFileUrl(URL.createObjectURL(upload));
    setUploadedFile(upload);
    setImageCheck(check);
    setStep(3);
  };
  const onDrop = (event: DragEvent<HTMLDivElement>) => { event.preventDefault(); setDragActive(false); void handleFile(event.dataTransfer.files?.[0]); };
  const onInput = (event: ChangeEvent<HTMLInputElement>) => void handleFile(event.target.files?.[0]);
  const forgetRun = () => { abortRef.current?.abort(); if (recordId.current) void removeDraft(recordId.current); recordId.current = ""; };
  /** In a clinic the photo is already on its way: cancelling takes the screening back from the device and the server. */
  const cancelScan = () => {
    const id = recordId.current;
    forgetRun();
    if (!clinic || !id) return;
    setScanning(false);
    setProgress(null);
    void removeWaiting(id).then(() => api("DELETE", `/screenings/${id}`)).catch(() => undefined).then(notifyHistory);
  };
  const clearPhoto = () => { fileRun.current++; failedId.current = ""; forgetRun(); if (unsavedRef.current?.scan.recordId) void removeDraft(unsavedRef.current.scan.recordId); unsavedRef.current = null; setUnsaved(false); setExtracting(null); setFileName(""); setFileUrl(""); setUploadedFile(null); setImageCheck(null); setVideoFrames(null); setPickedFrames([]); setSavedScan(null); setScanError(""); setUnreadable(false); };
  const mayLeaveResult = () => !unsaved || window.confirm(t("notSavedConfirm"));
  const restart = () => { if (!mayLeaveResult()) return; clearPhoto(); setStep(1); setForm(EMPTY_FORM); setPatientId(""); };
  /** The other eye of the same patient: the same name, age, notes and number, also when the number was given automatically. */
  const secondEye = () => { if (!savedScan || !mayLeaveResult()) return; const { id, eye: done } = savedScan; clearPhoto(); setPatientId(savedScan.patientId ?? ""); setForm((now) => ({ ...now, id })); setEye(done === "OS" ? "OD" : "OS"); setStep(2); };
  const found = usePatientSearch(clinic && !patientId ? form.name : "");
  const nameTyped = (value: string) => {
    const known = found.find((patient) => patientLabel(patient) === value);
    if (known) { setPatientId(known.id); setForm((now) => ({ ...now, name: known.name, id: known.number, age: known.age === null ? now.age : String(known.age) })); }
    else { setPatientId(""); setForm((now) => ({ ...now, name: value })); }
  };
  const submitPatient = (event: FormEvent) => {
    event.preventDefault();
    if (hasIin(form.name, form.id, form.notes)) { setFormError(t("err_iin_not_allowed")); return; }
    setFormError("");
    goTo(2);
  };
  const qualityOk = !imageCheck?.issues.length && !unreadable;
  const openPicker = () => fileInput.current?.click();
  /** The arrow goes one step back. During an analysis and from the result it leaves the screen; nothing is lost. */
  const goBack = () => { if (scanning || step === 1 || step === 4) onBack(); else goTo(step - 1); };

  return (
    <div className={`page page--flow${step === 4 ? " page--results" : ""}`}>
      <header className="flow-head">
        <button className="icon-btn" onClick={goBack} aria-label={t("back")}><ArrowLeft size={20} /></button>
        <h1>{t("newScreening")}</h1>
      </header>
      <Stepper step={step} />
      <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp,image/*,video/mp4,video/quicktime,video/webm,video/*" onChange={onInput} hidden />

      {step === 1 && <section className="flow-card">
        <h2>{t("essentialsTitle")}</h2>
        <p className="lead">{t("newPatientHint")}</p>
        {clinic && !clinic.realPatients && <p className="note note--warn"><AlertCircle size={18} />{t("testPatientsOnly")}</p>}
        <form className="form" onSubmit={submitPatient}>
          <label className="field"><span className="field__label">{t("patientName")}</span><input autoFocus={!isTouchDevice()} value={form.name} onChange={(e) => nameTyped(e.target.value)} placeholder="Aigerim Sadykova" autoComplete="off" list="known-patients" /></label>
          <datalist id="known-patients">{found.map((patient) => <option key={patient.id} value={patientLabel(patient)} />)}</datalist>
          <div className="form__row">
            <label className="field field--age"><span className="field__label">{t("age")}</span><input inputMode="numeric" value={form.age} onChange={(e) => setForm({ ...form, age: e.target.value.replace(/[^\d]/g, "").slice(0, 3) })} placeholder={t("years")} /></label>
            <label className="field"><span className="field__label">{t("patientId")}</span><input value={form.id} onChange={(e) => { setPatientId(""); setForm({ ...form, id: e.target.value }); }} placeholder="VE-00000" autoComplete="off" /></label>
          </div>
          {clinic && <p className="field__help">{t("numberHelp")}</p>}
          <label className="field"><span className="field__label">{t("symptoms")} <span className="field__opt">{t("optionalShort")}</span></span><textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder={t("notePlaceholder")} rows={3} /></label>
          {clinic && <label className="agree"><input type="checkbox" required /><span>{t("consent")}</span></label>}
          {formError && <p className="note note--error" role="alert"><AlertCircle size={18} />{formError}</p>}
          <div className="flow-actions"><button className="btn btn--primary btn--block" type="submit">{t("continueCapture")}<ChevronRight size={18} /></button></div>
        </form>
      </section>}

      {step === 2 && <section className="flow-card">
        <h2>{t("captureTitle")}</h2>
        <p className="lead">{t("captureHelp")}</p>
        <div className="field"><span className="field__label" id="eye-label">{t("eyeQuestion")}</span>
          <div className="seg seg--eye" role="radiogroup" aria-labelledby="eye-label">
            <button type="button" role="radio" aria-checked={eye === "OS"} className={eye === "OS" ? "is-active" : ""} onClick={() => setEye("OS")}>{t("leftEye")} <b>OS</b></button>
            <button type="button" role="radio" aria-checked={eye === "OD"} className={eye === "OD" ? "is-active" : ""} onClick={() => setEye("OD")}>{t("rightEye")} <b>OD</b></button>
          </div>
        </div>
        <div role="button" tabIndex={0} aria-label={t("uploadImage")} className={`dropzone${dragActive ? " is-dragging" : ""}`} onDragOver={(e) => { e.preventDefault(); setDragActive(true); }} onDragLeave={() => setDragActive(false)} onDrop={onDrop} onClick={openPicker} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openPicker(); } }}>
          <span className="dropzone__aperture"><ImageUp size={28} /></span>
          <strong>{extracting !== null ? <><Loader2 size={16} className="spin" /> {t("videoExtracting").replace("{value}", String(extracting))}</> : fileName || t("chooseFile")}</strong>
          <span>{fileName ? t("imageReady") : t("dropHere")}</span>
        </div>
        {scanError ? <p className="note note--error" role="alert"><AlertCircle size={18} />{scanError}</p> : <p className="note"><Info size={18} />{t("imageHint")}</p>}
        <div className="flow-actions">
          <button className="btn btn--primary btn--block" onClick={() => { if (isDoubleTap()) return; if (fileName) goTo(3); else openPicker(); }}>{fileName ? t("reviewImage") : t("uploadImage")}<Upload size={18} /></button>
          <button className="btn btn--ghost btn--block" onClick={() => goTo(1)}>{t("backPatient")}</button>
        </div>
      </section>}

      {step === 3 && <section className="flow-card">
        <h2>{t("reviewTitle")}</h2>
        <p className="lead">{t("reviewHelp")}</p>
        <figure className={`preview${scanning ? " is-scanning" : ""}`}>
          {fileUrl ? <img src={fileUrl} alt={t("uploadedPreview")} /> : <FundusArt />}
          <figcaption><span className="chip chip--dark">{eye} · {eye === "OS" ? t("leftEye") : t("rightEye")}</span><span className={`chip ${qualityOk ? "chip--ok" : "chip--warn"}`}>{qualityOk ? <Check size={13} /> : <AlertCircle size={13} />}{qualityOk ? t("qualityGood") : t("qualityCheck")}</span></figcaption>
        </figure>
        {videoFrames && <p className="frames-pick-label">{t("framesPick").replace("{n}", String(pickedFrames.length)).replace("{sec}", String(pickedFrames.length * 50))}</p>}
        {videoFrames && <div className="frames-strip" aria-label={t("videoBadge").replace("{n}", String(pickedFrames.length))}>
          {videoFrames.frames.map((frame) => {
            const on = pickedFrames.includes(frame.time);
            return <button type="button" key={frame.time} className={`frame-pick${on ? " is-on" : ""}`} aria-pressed={on} disabled={scanning} onClick={() => togglePicked(frame.time)}>
              <img src={frame.preview} alt="" /><span className="frame-pick__check">{on && <Check size={13} />}</span><span className="frame-pick__time">{frame.time.toFixed(1)} {t("sec")}</span>
            </button>;
          })}
        </div>}
        {videoFrames && <p className="note"><Info size={18} />{t("framesPickHint")}</p>}
        {Boolean(imageCheck?.issues.length) && <p className="note note--warn"><AlertCircle size={18} />{imageCheck?.issues.map((issue) => t(`issue_${issue}`)).join(" ")}</p>}
        <div className="file-line"><FileText size={17} /><span className="file-line__name">{fileName}</span>{imageCheck && <span className="file-line__dim">{imageCheck.width}×{imageCheck.height}</span>}<button className="link-btn" onClick={() => { cancelScan(); openPicker(); }} disabled={scanning}><RotateCcw size={15} />{t("replace")}</button></div>
        {progress ? <p className={`note${progress.state === "offline" ? " note--warn" : ""}`} role="status">{progress.state === "offline" ? <CloudOff size={18} /> : <Loader2 size={18} className="spin" />}<span>{progress.state === "offline" ? t("waitingHelp") : progress.state === "sending" ? t("sendingPhotos") : [progress.photos > 1 && t("videoFrameProgress").replace("{i}", String(Math.min(progress.analysed + 1, progress.photos))).replace("{n}", String(progress.photos)), t("queuedHelp"), progress.ahead > 0 && t("queueAhead").replace("{n}", String(progress.ahead))].filter(Boolean).join(" ")}</span></p>
          : <p className={`note${slowHint ? " note--warn" : ""}`}>{scanning ? <Loader2 size={18} className="spin" /> : <ShieldCheck size={18} />}{frameProgress ? t("videoFrameProgress").replace("{i}", String(frameProgress.i)).replace("{n}", String(frameProgress.n)) + (slowHint && frameProgress.i === 1 ? ` ${t("coldStart")}` : "") : slowHint ? t("coldStart") : t(clinic ? "photoToServer" : "modelInference")}</p>}
        {scanError && <p className="note note--error" role="alert"><AlertCircle size={18} />{scanError}</p>}
        <div className="flow-actions">
          {unreadable ? <button className="btn btn--primary btn--block" onClick={openPicker}><RotateCcw size={18} />{t("retakePhoto")}</button> : clinic && scanning ? <button className="btn btn--primary btn--block" onClick={restart}><Plus size={18} />{t("nextPatient")}</button> : <button className="btn btn--primary btn--block" onClick={() => { if (!isDoubleTap()) void beginScan(); }} disabled={scanning}>{scanning ? <Loader2 size={18} className="spin" /> : <ScanEye size={18} />}{scanning ? t("analyzing") : t("runScreening")}</button>}
          {scanning ? <button className="btn btn--ghost btn--block" onClick={cancelScan}>{t("cancel")}</button> : <button className="btn btn--ghost btn--block" onClick={() => goTo(2)}>{t("backCapture")}</button>}
        </div>
      </section>}

      {step === 4 && savedScan && (savedScan.hidden
        ? <HiddenResult scan={savedScan} onReviewed={() => void showAnswer()} onSecondEye={secondEye} onRestart={restart} onOpenHistory={onOpenHistory} />
        : <Results scan={savedScan} unsaved={unsaved} onSecondEye={secondEye} onRestart={restart} onOpenHistory={onOpenHistory} />)}
    </div>
  );
}
