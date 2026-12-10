'use client';

import { type ReactNode, useEffect, useRef, useState } from 'react';
import {
    ChevronLeft, ChevronRight, Loader2, AlertCircle, X,
    Upload, CheckCircle2, XCircle, Clock, Scan, Eye, FileText,
    ShieldCheck
} from 'lucide-react';
import { Dropdown } from '@/components/ui/select-dropdown';
import { InfoTip } from '@/components/ui/info-tip';
import { onFreshFileClick } from '@/lib/storage/freshFileLink';

// Re-export so existing `import { Dropdown } from './shared'` callers keep working.
export { Dropdown };

// ─── Section Card ───────────────────────────────────────────────────────────

export function SectionCard({ title, children, action }: {
    title: string;
    children: ReactNode;
    action?: ReactNode;
}) {
    return (
        <div className="bg-white rounded-2xl sm:rounded-[24px] border border-[#E9ECEF] shadow-[0_8px_30px_rgb(0,0,0,0.02)]">
            <div className="flex items-center justify-between px-4 pt-5 pb-3 sm:px-8 sm:pt-8 sm:pb-4">
                <div className="flex items-center gap-3 sm:gap-4">
                    <div className="w-[3px] h-6 bg-[#0047AB] rounded-full" />
                    <h3 className="text-base sm:text-lg font-black text-gray-900 tracking-tight">{title}</h3>
                </div>
                {action}
            </div>
            <div className="px-4 pb-5 pt-1 sm:px-8 sm:pb-8 sm:pt-2">{children}</div>
        </div>
    );
}

// ─── Input Field ────────────────────────────────────────────────────────────

export function InputField({ label, value, onChange, onBlur, error, placeholder, required, type = 'text', disabled, className, inputMode, maxLength }: {
    label: string;
    value: string;
    onChange: (v: string) => void;
    onBlur?: () => void;
    error?: string;
    placeholder?: string;
    required?: boolean;
    type?: string;
    disabled?: boolean;
    className?: string;
    inputMode?: 'text' | 'numeric' | 'tel' | 'email' | 'url' | 'search' | 'decimal' | 'none';
    maxLength?: number;
}) {
    return (
        <div className={`space-y-1.5 sm:space-y-2 ${className || ''}`}>
            <label className="text-sm font-bold text-gray-900 px-1">
                {label} {required && <span className="text-red-500">*</span>}
            </label>
            <input
                type={type}
                value={value ?? ''}
                onChange={e => onChange(e.target.value)}
                onBlur={onBlur}
                placeholder={placeholder}
                disabled={disabled}
                inputMode={inputMode}
                maxLength={maxLength}
                className={`w-full h-10 sm:h-11 px-4 bg-white border-2 rounded-xl outline-none transition-all text-sm placeholder-gray-400 ${
                    disabled ? 'bg-gray-50 border-[#F5F5F5] text-gray-400' :
                    error ? 'border-red-400 focus:border-red-500' :
                    'border-[#EBEBEB] focus:border-[#1D4ED8] focus:ring-4 focus:ring-blue-50/50'
                }`}
            />
            {error && <p className="text-[10px] text-red-500 font-bold px-1">{error}</p>}
        </div>
    );
}

// ─── Select Field ───────────────────────────────────────────────────────────
// The custom dropdown now lives in components/ui/select-dropdown.tsx (portal +
// fixed positioning so it never overlaps the sticky navbar). Re-exported here
// so existing `import { Dropdown } from './shared'` callers keep working.

export function SelectField({ label, value, onChange, options, error, placeholder, required, disabled }: {
    label: string;
    value: string;
    onChange: (v: string) => void;
    options: { value: string; label: string }[];
    error?: string;
    placeholder?: string;
    required?: boolean;
    disabled?: boolean;
}) {
    return (
        <div className="space-y-1.5 sm:space-y-2">
            <label className="text-sm font-bold text-gray-900 px-1">
                {label} {required && <span className="text-red-500">*</span>}
            </label>
            <Dropdown
                value={value}
                onChange={onChange}
                options={options}
                placeholder={placeholder}
                disabled={disabled}
                error={!!error}
            />
            {error && <p className="text-[10px] text-red-500 font-bold px-1">{error}</p>}
        </div>
    );
}

// ─── Text Area Field ────────────────────────────────────────────────────────

export function TextAreaField({ label, value, onChange, error, placeholder, required, disabled, rows = 2 }: {
    label: string;
    value: string;
    onChange: (v: string) => void;
    error?: string;
    placeholder?: string;
    required?: boolean;
    disabled?: boolean;
    rows?: number;
}) {
    return (
        <div className="space-y-1.5 sm:space-y-2">
            <label className="text-sm font-bold text-gray-900 px-1">
                {label} {required && <span className="text-red-500">*</span>}
            </label>
            <textarea
                value={value ?? ''}
                onChange={e => onChange(e.target.value)}
                placeholder={placeholder}
                disabled={disabled}
                rows={rows}
                className={`w-full px-4 py-3 bg-white border-2 rounded-xl outline-none transition-all text-sm placeholder-gray-400 resize-none ${
                    disabled ? 'bg-gray-50 border-[#F5F5F5] text-gray-400' :
                    error ? 'border-red-400' :
                    'border-[#EBEBEB] focus:border-[#1D4ED8] focus:ring-4 focus:ring-blue-50/50'
                }`}
            />
            {error && <p className="text-[10px] text-red-500 font-bold px-1">{error}</p>}
        </div>
    );
}

// ─── Document Card ──────────────────────────────────────────────────────────

export type DocStatus = 'not_uploaded' | 'uploaded' | 'verified' | 'rejected' | 'reupload_requested' | 'pending';
export type VerificationStatus = 'pending' | 'initiating' | 'awaiting_action' | 'in_progress' | 'success' | 'failed';

// Dealer-facing status labels (simplified from internal statuses)
function getDealerStatus(uploaded: boolean, status?: string): { label: string; color: string; dotColor: string; icon: 'check' | 'error' | 'clock' | 'upload' | 'reupload' } {
    if (!uploaded) return { label: 'Not Uploaded', color: 'text-gray-400', dotColor: 'bg-gray-300', icon: 'upload' };
    const s = (status || '').toLowerCase();
    if (s === 'success' || s === 'verified') return { label: 'Verified', color: 'text-green-600', dotColor: 'bg-green-500', icon: 'check' };
    if (s === 'failed' || s === 'rejected' || s === 'reupload_requested') return { label: 'Reupload Required', color: 'text-red-600', dotColor: 'bg-red-500', icon: 'reupload' };
    if (s === 'uploaded' || s === '') return { label: 'Uploaded', color: 'text-emerald-600', dotColor: 'bg-emerald-500', icon: 'check' };
    return { label: 'Uploaded - Pending Review', color: 'text-blue-600', dotColor: 'bg-amber-500', icon: 'clock' };
}

export function DocumentCard({ label, required, uploaded, status, failedReason, onUpload, disabled, fileUrl, hint, hintTip, skipped, onSkip, onUndoSkip }: {
    label: string;
    required?: boolean;
    uploaded: boolean;
    status?: string;
    failedReason?: string | null;
    onUpload: (file: File) => void;
    disabled?: boolean;
    fileUrl?: string | null;
    // Optional helper text shown under the label (e.g. which documents are
    // acceptable for this slot). Hidden once a file has been uploaded.
    hint?: string | null;
    // The rest of the hint, behind an "i" (writing standard rule 4).
    hintTip?: string | null;
    // E-392 — this document was skipped with a reason (shown instead of "Required").
    skipped?: { reason: string } | null;
    // E-392 — offer "Skip" (with a reason) while nothing is uploaded. Absent for
    // Aadhaar / PAN, which can never be skipped.
    onSkip?: (reason: string) => Promise<void> | void;
    onUndoSkip?: () => Promise<void> | void;
}) {
    const dealerStatus = getDealerStatus(uploaded, status);
    const isPdf = !!fileUrl && /\.pdf($|\?)/i.test(fileUrl);
    const isImage = !!fileUrl && !isPdf;
    const s = (status || '').toLowerCase();
    const isFullyVerified = s === 'success' || s === 'verified';
    const isRejected = dealerStatus.icon === 'reupload' || dealerStatus.icon === 'error';
    const isUploadedOnly = uploaded && dealerStatus.icon === 'check' && !isFullyVerified;
    const isPending = uploaded && !isFullyVerified && !isRejected && !isUploadedOnly;

    const border = !uploaded
        ? 'border-dashed border-gray-200 hover:border-[#0047AB]/60'
        : isFullyVerified || isUploadedOnly
            ? 'border-emerald-200 hover:border-emerald-400'
            : isRejected
                ? 'border-red-200 hover:border-red-400'
                : 'border-amber-200 hover:border-amber-400';

    const pill = !uploaded
        ? { bg: 'bg-gray-100', text: 'text-gray-500', label: required ? 'Required' : 'Optional' }
        : isFullyVerified
            ? { bg: 'bg-emerald-50', text: 'text-emerald-700', label: 'Verified' }
            : isUploadedOnly
                ? { bg: 'bg-emerald-50', text: 'text-emerald-700', label: 'Uploaded' }
                : isRejected
                    ? { bg: 'bg-red-50', text: 'text-red-700', label: 'Re-upload' }
                    : { bg: 'bg-amber-50', text: 'text-amber-700', label: 'Pending' };

    return (
        <div className={`group relative rounded-2xl border-2 bg-white transition-all duration-200 hover:shadow-lg hover:-translate-y-0.5 overflow-hidden ${border} ${disabled ? 'opacity-50 pointer-events-none' : ''}`}>
            <label className={`block ${disabled ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
                <input
                    type="file"
                    className="hidden"
                    accept="image/png,image/jpeg,image/jpg,application/pdf"
                    disabled={disabled}
                    onChange={e => e.target.files?.[0] && onUpload(e.target.files[0])}
                />

                {/* Preview area */}
                <div className="relative aspect-[4/3] bg-gradient-to-br from-gray-50 to-gray-100">
                    {isImage && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={fileUrl!} alt={label} loading="lazy" decoding="async" className="w-full h-full object-cover" />
                    )}
                    {isPdf && (
                        <div className="w-full h-full flex flex-col items-center justify-center">
                            <div className="w-14 h-16 bg-white rounded-lg shadow-sm border border-gray-200 flex flex-col items-center justify-center">
                                <FileText className="w-6 h-6 text-red-400" strokeWidth={2.2} />
                                <span className="text-[8px] font-black text-red-500 tracking-wider mt-0.5">PDF</span>
                            </div>
                        </div>
                    )}
                    {!uploaded && (
                        <div className="w-full h-full flex flex-col items-center justify-center">
                            <div className="w-12 h-12 rounded-full bg-white shadow-sm border border-gray-200 flex items-center justify-center mb-2 group-hover:border-[#0047AB]/40 transition-colors">
                                <Upload className="w-5 h-5 text-gray-400 group-hover:text-[#0047AB] transition-colors" />
                            </div>
                            <span className="text-[10px] font-bold uppercase tracking-wider text-gray-400 group-hover:text-[#0047AB] transition-colors">Tap to Upload</span>
                        </div>
                    )}

                    {/* Status dot — top right */}
                    <span className={`absolute top-2.5 right-2.5 w-3 h-3 rounded-full ring-2 ring-white shadow-sm ${dealerStatus.dotColor}`} />

                    {/* Required badge — top left (only when not uploaded) */}
                    {!uploaded && required && (
                        <span className="absolute top-2.5 left-2.5 px-1.5 py-0.5 rounded-md bg-red-500 text-white text-[9px] font-black uppercase tracking-wide shadow-sm">Required</span>
                    )}

                    {/* Hover overlay (only when uploaded) */}
                    {uploaded && (
                        <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/20 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-200 flex items-end justify-center pb-3 gap-2">
                            {fileUrl && (
                                <a
                                    href={fileUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={e => { e.stopPropagation(); onFreshFileClick(e, fileUrl); }}
                                    className="px-3 py-1.5 bg-white/95 backdrop-blur rounded-lg text-[11px] font-bold text-gray-900 flex items-center gap-1.5 hover:bg-white shadow-md"
                                >
                                    <Eye className="w-3.5 h-3.5" /> View
                                </a>
                            )}
                            <span className="px-3 py-1.5 bg-[#0047AB] rounded-lg text-[11px] font-bold text-white flex items-center gap-1.5 shadow-md">
                                <Upload className="w-3.5 h-3.5" /> Re-upload
                            </span>
                        </div>
                    )}
                </div>

                {/* Label + status pill */}
                <div className="px-3 py-3 border-t border-gray-100">
                    <p className="text-xs font-bold text-gray-900 truncate leading-tight">{label}</p>
                    <div className="flex items-center gap-1.5 mt-1.5">
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${pill.bg} ${pill.text}`}>
                            {(isFullyVerified || isUploadedOnly) && <CheckCircle2 className="w-2.5 h-2.5" />}
                            {isRejected && <XCircle className="w-2.5 h-2.5" />}
                            {isPending && <Clock className="w-2.5 h-2.5" />}
                            {pill.label}
                        </span>
                    </div>
                    {hint && !uploaded && (
                        <p className="text-[10px] text-gray-500 mt-1.5 leading-snug">
                            {hint}
                            {hintTip && <>{" "}<InfoTip>{hintTip}</InfoTip></>}
                        </p>
                    )}
                    {failedReason && (
                        <p className="text-[10px] text-red-500 mt-1.5 leading-snug line-clamp-2">{failedReason}</p>
                    )}
                </div>
            </label>
            {!uploaded && (skipped || onSkip) && (
                <SkipFooter skipped={skipped ?? null} onSkip={onSkip} onUndoSkip={onUndoSkip} disabled={disabled} />
            )}
        </div>
    );
}

/** E-392 — "Skip" with a reason under a document card, or the recorded skip. */
function SkipFooter({ skipped, onSkip, onUndoSkip, disabled }: {
    skipped: { reason: string } | null;
    onSkip?: (reason: string) => Promise<void> | void;
    onUndoSkip?: () => Promise<void> | void;
    disabled?: boolean;
}) {
    const [open, setOpen] = useState(false);
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    if (skipped) {
        return (
            <div className="px-3 pb-3 -mt-1">
                <p className="text-[10px] leading-snug text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1.5">
                    <b>Skipped</b> — {skipped.reason}
                    {onUndoSkip && !disabled && (
                        <button type="button" className="ml-1 font-bold text-[#0047AB] hover:underline" onClick={() => void onUndoSkip()}>
                            Undo
                        </button>
                    )}
                </p>
            </div>
        );
    }
    if (!onSkip || disabled) return null;
    if (!open) {
        return (
            <div className="px-3 pb-3 -mt-1">
                <button type="button" onClick={() => setOpen(true)} className="text-[10px] font-bold text-gray-500 hover:text-[#0047AB] hover:underline">
                    Don&apos;t have it? Skip
                </button>
            </div>
        );
    }
    return (
        <div className="px-3 pb-3 -mt-1 space-y-1.5">
            <textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                rows={2}
                maxLength={500}
                placeholder="Why can't it be given? (required)"
                className="w-full rounded-lg border border-gray-300 px-2 py-1 text-[11px]"
            />
            <div className="flex gap-2">
                <button
                    type="button"
                    disabled={busy || reason.trim().length < 3}
                    onClick={async () => {
                        setBusy(true);
                        try {
                            await onSkip(reason.trim());
                            setOpen(false);
                            setReason('');
                        } finally {
                            setBusy(false);
                        }
                    }}
                    className="rounded-md bg-amber-600 px-2 py-1 text-[10px] font-bold text-white disabled:opacity-50"
                >
                    {busy ? 'Saving…' : 'Skip'}
                </button>
                <button type="button" onClick={() => setOpen(false)} className="text-[10px] text-gray-500">Cancel</button>
            </div>
        </div>
    );
}

// ─── Status Badge ───────────────────────────────────────────────────────────

const BADGE_CONFIG: Record<string, { bg: string; text: string; label: string }> = {
    pending: { bg: 'bg-yellow-50', text: 'text-yellow-700', label: 'Pending' },
    initiating: { bg: 'bg-yellow-50', text: 'text-yellow-700', label: 'Pending' },
    awaiting_action: { bg: 'bg-gray-100', text: 'text-gray-600', label: 'Awaiting Action' },
    in_progress: { bg: 'bg-blue-50', text: 'text-blue-700', label: 'In Progress' },
    processing: { bg: 'bg-blue-50', text: 'text-blue-700', label: 'Processing' },
    success: { bg: 'bg-green-50', text: 'text-green-700', label: 'Verified' },
    verified: { bg: 'bg-green-50', text: 'text-green-700', label: 'Verified' },
    failed: { bg: 'bg-red-50', text: 'text-red-700', label: 'Failed' },
    rejected: { bg: 'bg-red-50', text: 'text-red-700', label: 'Rejected' },
    uploaded: { bg: 'bg-blue-50', text: 'text-blue-700', label: 'Uploaded' },
    not_uploaded: { bg: 'bg-gray-50', text: 'text-gray-500', label: 'Not Uploaded' },
    not_started: { bg: 'bg-gray-100', text: 'text-gray-500', label: 'Not started' },
};

export function StatusBadge({ status }: { status: string }) {
    const c = BADGE_CONFIG[status] || BADGE_CONFIG.pending;
    return <span className={`px-3 py-1 rounded-full text-xs font-bold ${c.bg} ${c.text}`}>{c.label}</span>;
}

// ─── Progress Header ────────────────────────────────────────────────────────

export function ProgressHeader({
    title, subtitle, step, totalSteps = 5, workflowLabel = 'Workflow Progress',
    onBack, onPrev, onNext, onStepClick, lockedSteps,
    rightAction,
}: {
    title: string;
    subtitle?: string;
    step: number;
    totalSteps?: number;
    workflowLabel?: string;
    onBack: () => void;
    onPrev?: () => void;
    onNext?: () => void;
    onStepClick?: (targetStep: number) => void;
    // Step indices that should be visually disabled and unclickable in the
    // progress bar (e.g. Step 4 while Step 3 is still under admin review).
    // Locked steps also block the right-chevron's onNext.
    lockedSteps?: number[];
    rightAction?: ReactNode;
}) {
    const canGoPrev = step > 1;
    const isLocked = (idx: number) => !!lockedSteps?.includes(idx);
    // Note: lockedSteps only affects the progress-bar dots. The right
    // chevron stays enabled and is the dealer's escape hatch.
    const canGoNext = step < totalSteps;
    return (
        // px-4 on mobile keeps the title + progress inset from the screen edge
        // even though the page runs cards full-bleed (px-0); removed at sm+.
        <header className="mb-8 px-4 sm:px-0 flex flex-col gap-4 sm:flex-row sm:justify-between sm:items-start">
            <div className="flex gap-4">
                <button
                    onClick={onBack}
                    aria-label="Back to lead creation"
                    className="mt-1 p-2 hover:bg-white transition-colors rounded-lg"
                >
                    <ChevronLeft className="w-6 h-6 text-gray-900" />
                </button>
                <div>
                    <h1 className="text-2xl sm:text-[28px] font-black text-gray-900 leading-tight tracking-tight">{title}</h1>
                    {subtitle && <p className="text-sm text-gray-500 mt-0.5">{subtitle}</p>}
                </div>
            </div>
            {/* On phones the progress block and the right-action (e.g. Refresh)
                share one row — progress left, action bottom-aligned on the right —
                so the action no longer floats on its own line. Desktop keeps the
                stacked, right-aligned column. */}
            <div className="flex flex-row items-center justify-between gap-4 w-full sm:flex-col sm:items-end sm:w-auto">
                <div>
                    <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest text-left sm:text-right mb-1.5">
                        {workflowLabel}
                    </p>
                    <div className="flex items-center gap-3 sm:gap-4">
                        <span className="text-xs font-bold text-[#1D4ED8] whitespace-nowrap">
                            Step {step} of {totalSteps}
                        </span>
                        <div className="flex items-center gap-2">
                            <button
                                type="button"
                                onClick={onPrev}
                                disabled={!canGoPrev || !onPrev}
                                aria-label="Previous step"
                                className="p-1 rounded-md text-gray-600 hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent transition-colors"
                            >
                                <ChevronLeft className="w-4 h-4" />
                            </button>
                            {/* Dot rail hidden on phones — it's wider than the
                                viewport; "Step X of Y" + chevrons convey progress. */}
                            <div className="hidden sm:flex gap-2.5">
                                {Array.from({ length: totalSteps }, (_, i) => {
                                    const idx = i + 1;
                                    const reached = idx <= step;
                                    const locked = isLocked(idx);
                                    const clickable = !!onStepClick && !locked;
                                    return (
                                        <button
                                            type="button"
                                            key={idx}
                                            onClick={clickable ? () => onStepClick?.(idx) : undefined}
                                            disabled={!clickable}
                                            aria-label={locked ? `Step ${idx} locked` : `Jump to step ${idx}`}
                                            aria-current={idx === step ? 'step' : undefined}
                                            title={locked ? 'Locked — complete the previous step first' : undefined}
                                            className={`h-[6px] w-8 sm:w-[50px] rounded-full transition-all duration-300 ${
                                                reached ? 'bg-[#0047AB]' : 'bg-gray-200'
                                            } ${locked ? 'opacity-40 cursor-not-allowed' : clickable ? 'cursor-pointer hover:opacity-80' : 'cursor-default'}`}
                                        />
                                    );
                                })}
                            </div>
                            <button
                                type="button"
                                onClick={onNext}
                                disabled={!canGoNext || !onNext}
                                aria-label="Next step"
                                className="p-1 rounded-md text-gray-600 hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent transition-colors"
                            >
                                <ChevronRight className="w-4 h-4" />
                            </button>
                        </div>
                    </div>
                </div>
                {rightAction}
            </div>
        </header>
    );
}

// ─── Sticky Bottom Bar ──────────────────────────────────────────────────────

export function StickyBottomBar({ children, lastSaved }: {
    children: ReactNode;
    lastSaved?: string | null;
}) {
    // A saved state shows a solid green dot; an unsaved one shows an open ring —
    // a compact status indicator instead of the old full-width "NOT SAVED" pill.
    const isSaved = !!lastSaved && lastSaved !== 'Not saved';
    return (
        <div className="sticky bottom-0 left-0 right-0 z-30 bg-[#F8F9FB]/90 backdrop-blur-md border-t border-gray-200/70">
            <div className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-10">
                {/* Slim single row on desktop; on phones the status sits above a
                    right-aligned action group so the bar stays compact. */}
                <div className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                    <span className="flex items-center gap-2 text-xs font-medium text-gray-400 whitespace-nowrap">
                        <span className={`inline-block w-2 h-2 rounded-full ${isSaved ? 'bg-green-500' : 'border border-gray-400'}`} />
                        {lastSaved || 'Not saved'}
                    </span>
                    <div className="flex items-center justify-end gap-2 sm:gap-3">{children}</div>
                </div>
            </div>
        </div>
    );
}

// ─── Error Banner ───────────────────────────────────────────────────────────

export function ErrorBanner({ message, onDismiss }: { message: string | null; onDismiss: () => void }) {
    if (!message) return null;
    return (
        <div className="mb-6 bg-red-50 border border-red-200 p-4 rounded-xl flex items-center justify-between">
            <div className="flex items-center gap-3 text-red-700 font-medium text-sm">
                <AlertCircle className="w-5 h-5 flex-shrink-0" />
                {message}
            </div>
            <button onClick={onDismiss} className="p-1 hover:bg-white rounded-md transition-colors">
                <X className="w-5 h-5" />
            </button>
        </div>
    );
}

// ─── Button Variants ────────────────────────────────────────────────────────

export function PrimaryButton({ children, onClick, disabled, loading, className }: {
    children: ReactNode;
    onClick?: () => void;
    disabled?: boolean;
    loading?: boolean;
    className?: string;
}) {
    return (
        <button
            onClick={onClick}
            disabled={disabled || loading}
            className={`px-4 sm:px-8 py-2.5 bg-[#0047AB] text-white rounded-xl text-sm font-bold hover:bg-[#003580] transition-all flex items-center justify-center gap-2 min-w-0 disabled:opacity-50 disabled:cursor-not-allowed ${className || ''}`}
        >
            {loading && <Loader2 className="w-4 h-4 animate-spin" />}
            {children}
        </button>
    );
}

export function SecondaryButton({ children, onClick, disabled, loading }: {
    children: ReactNode;
    onClick?: () => void;
    disabled?: boolean;
    loading?: boolean;
}) {
    return (
        <button
            onClick={onClick}
            disabled={disabled || loading}
            className="px-4 sm:px-8 py-2.5 border-2 border-[#0047AB] rounded-xl text-sm font-bold text-[#0047AB] hover:bg-blue-50 transition-all flex items-center justify-center gap-2 min-w-0 disabled:opacity-50"
        >
            {loading && <Loader2 className="w-4 h-4 animate-spin" />}
            {children}
        </button>
    );
}

export function OutlineButton({ children, onClick, disabled }: {
    children: ReactNode;
    onClick?: () => void;
    disabled?: boolean;
}) {
    return (
        <button
            onClick={onClick}
            disabled={disabled}
            className="px-4 sm:px-8 py-2.5 border-2 border-[#EBEBEB] rounded-xl text-sm font-bold text-gray-700 hover:bg-gray-50 transition-all min-w-0 disabled:opacity-50"
        >
            {children}
        </button>
    );
}

// ─── OCR Auto-fill Modal ────────────────────────────────────────────────────

export function OCRModal({ open, onClose, onResult }: {
    open: boolean;
    onClose: () => void;
    onResult: (data: any) => void;
}) {
    const [aadhaarFront, setAadhaarFront] = useState<File | null>(null);
    const [aadhaarBack, setAadhaarBack] = useState<File | null>(null);
    const [scanning, setScanning] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [errorDiag, setErrorDiag] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [scanStatus, setScanStatus] = useState<string>('');

    if (!open) return null;

    const handleScan = async () => {
        if (!aadhaarFront || !aadhaarBack) {
            setError('Please upload both Aadhaar front and back');
            return;
        }

        setScanning(true);
        setError(null);
        setErrorDiag(null);
        setNotice(null);
        setScanStatus('Scanning Aadhaar...');

        try {
            const formData = new FormData();
            formData.append('aadhaarFront', aadhaarFront);
            formData.append('aadhaarBack', aadhaarBack);

            setScanStatus('Extracting details from Aadhaar...');

            const res = await fetch('/api/leads/autofillRequest', {
                method: 'POST',
                body: formData,
            });
            const data = await res.json();

            if (data.success) {
                onResult(data.data);
                const isFallback = data.data?.source === 'tesseract';
                const isPartial = data.data?.ocrStatus === 'partial'
                    && Array.isArray(data.data?.missingFields)
                    && data.data.missingFields.length > 0;
                if (isFallback) {
                    // Tesseract fallback — lower confidence than Decentro,
                    // dealer must verify each auto-filled field before
                    // submitting the form.
                    setNotice('Auto-filled with local OCR (lower confidence). Please verify each field before submitting.');
                    setTimeout(() => onClose(), 2200);
                } else if (isPartial) {
                    setNotice('Some details were filled in. Check the other fields after you close this.');
                    setTimeout(() => onClose(), 1500);
                } else {
                    onClose();
                }
            } else {
                const details = data.error?.details as
                    | { reason?: string; frontMessage?: string; backMessage?: string }
                    | undefined;

                if (details?.reason === 'account_config') {
                    // Decentro pricing/credits issue — not recoverable by the dealer.
                    // Close the modal and show a friendly notice so the dealer can
                    // proceed to fill the form manually.
                    setNotice('Auto-fill is temporarily unavailable. Please enter details manually below.');
                    setTimeout(() => onClose(), 1800);
                } else {
                    const base =
                        data.error?.message ||
                        'Could not read document. Please ensure image is clear.';
                    setError(base);
                    // Always surface the provider diagnostic in a muted sub-line.
                    // Not sensitive (same info the public Decentro endpoint returns
                    // to any IP allowlisted caller), and without it admins have to
                    // SSH to the VPS to diagnose real failures like "IP not
                    // allowed", "OTP required", or "pricing configuration".
                    setErrorDiag(details?.frontMessage || details?.backMessage || null);
                }
            }
        } catch {
            setError('Scanning failed. Please check your connection and try again.');
        } finally {
            setScanning(false);
            setScanStatus('');
        }
    };

    const handleClose = () => {
        setAadhaarFront(null);
        setAadhaarBack(null);
        setError(null);
        setErrorDiag(null);
        setNotice(null);
        onClose();
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
            <div className="bg-white rounded-2xl shadow-2xl max-w-lg w-full max-h-[90vh] overflow-y-auto p-6 sm:p-8">
                <div className="flex justify-between items-start mb-2">
                    <div>
                        <h3 className="text-xl font-black text-gray-900">Auto-fill Customer Details</h3>
                        <p className="text-sm text-gray-500 mt-1">
                            Upload Aadhaar to extract name, DOB, and address instantly.
                        </p>
                    </div>
                    <button onClick={handleClose} className="p-1 hover:bg-gray-100 rounded-lg">
                        <X className="w-5 h-5 text-gray-400" />
                    </button>
                </div>

                <div className="grid grid-cols-2 gap-4 mt-6">
                    <UploadBox
                        label="Aadhaar Front"
                        file={aadhaarFront}
                        onSelect={setAadhaarFront}
                        scanning={scanning}
                    />
                    <UploadBox
                        label="Aadhaar Back"
                        file={aadhaarBack}
                        onSelect={setAadhaarBack}
                        scanning={scanning}
                    />
                </div>

                {scanning && (
                    <div className="mt-4 flex flex-col items-center gap-2">
                        <div className="flex items-center gap-2 text-sm text-[#0047AB] font-medium">
                            <Loader2 className="w-4 h-4 animate-spin" />
                            {scanStatus || 'Processing...'}
                        </div>
                        <p className="text-xs text-gray-400">Usually under 5 seconds</p>
                    </div>
                )}

                {error && (
                    <p className="mt-4 text-sm text-red-600 font-medium">{error}</p>
                )}

                {errorDiag && (
                    <p className="mt-1 text-xs text-gray-500 font-mono break-all">
                        Details: {errorDiag}
                    </p>
                )}

                {notice && (
                    <p className="mt-4 text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 font-medium">
                        {notice}
                    </p>
                )}

                <div className="mt-6 space-y-3">
                    <button
                        onClick={handleScan}
                        disabled={!aadhaarFront || !aadhaarBack || scanning}
                        className="w-full py-3 bg-[#0047AB] text-white rounded-xl font-bold text-sm hover:bg-[#003580] transition-all disabled:opacity-50 flex items-center justify-center gap-2"
                    >
                        {scanning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Scan className="w-4 h-4" />}
                        Start Scanning
                    </button>
                    <button
                        onClick={handleClose}
                        disabled={scanning}
                        className="w-full py-3 border-2 border-[#EBEBEB] rounded-xl font-bold text-sm text-gray-700 hover:bg-gray-50 transition-all"
                    >
                        Cancel
                    </button>
                </div>

                <p className="text-xs text-gray-400 mt-4">
                    *Upload Aadhaar will be removed from system after data extraction
                </p>
            </div>
        </div>
    );
}

function UploadBox({ label, file, onSelect, scanning }: {
    label: string;
    file: File | null;
    onSelect: (f: File) => void;
    scanning: boolean;
}) {
    return (
        <label className={`flex flex-col items-center justify-center p-6 border-2 border-dashed rounded-2xl cursor-pointer transition-all min-h-[120px] ${
            file ? 'border-[#0047AB] bg-blue-50' : 'border-gray-200 hover:border-[#0047AB] hover:bg-gray-50'
        } ${scanning ? 'opacity-50 pointer-events-none' : ''}`}>
            <input
                type="file"
                className="hidden"
                accept="image/png,image/jpeg,image/jpg,application/pdf"
                onChange={e => e.target.files?.[0] && onSelect(e.target.files[0])}
            />
            {file ? (
                <CheckCircle2 className="w-8 h-8 text-[#0047AB] mb-2" />
            ) : (
                <Upload className="w-8 h-8 text-gray-300 mb-2" />
            )}
            <span className="text-sm font-bold text-gray-700">{label}</span>
            <span className="text-xs text-gray-400 mt-1">
                {file ? file.name.slice(0, 20) : 'Click to upload'}
            </span>
        </label>
    );
}

// ─── DigiLocker KYC Button ─────────────────────────────────────────────────
//
// Opens the Decentro DigiLocker SSO URL in a popup. The driver signs into
// DigiLocker, authorises iTarang, and submits. Our server-side callback
// fetches eAadhaar and stores it on the digilocker_transactions row. The
// parent window here polls /api/leads/digilocker/status/[txnId] every
// couple of seconds; when status === "document_fetched" we prefill the
// form. This approach is resilient to browser COOP rules that null
// window.opener across the cross-origin DigiLocker navigations — those
// rules make window.postMessage from the popup unreliable.
//
// Same onResult signature as OCRModal so the caller wires both buttons
// to a single handleOCRResult.

type DigilockerStatus = 'idle' | 'initiating' | 'awaiting' | 'success' | 'failed';

const POLL_INTERVAL_MS = 2000;
const POLL_MAX_DURATION_MS = 10 * 60 * 1000; // 10 min safety cap

export function DigilockerKycButton({ leadId, phone, onResult, disabled }: {
    leadId: string | null;
    phone?: string;
    onResult: (data: Record<string, unknown>) => void;
    disabled?: boolean;
}) {
    const [status, setStatus] = useState<DigilockerStatus>('idle');
    const [error, setError] = useState<string | null>(null);
    const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);
    const popupRef = useRef<Window | null>(null);
    const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
    const pollDeadlineRef = useRef<number>(0);
    const txnIdRef = useRef<string | null>(null);

    const cleanup = () => {
        if (pollRef.current) {
            clearInterval(pollRef.current);
            pollRef.current = null;
        }
        popupRef.current = null;
        txnIdRef.current = null;
    };

    useEffect(() => () => cleanup(), []);

    const openPopup = (url: string): Window | null => {
        const features = 'width=520,height=720,menubar=no,toolbar=no,location=yes,status=yes,resizable=yes,scrollbars=yes';
        return window.open(url, 'itarang-digilocker', features);
    };

    const startPolling = (transactionId: string) => {
        pollDeadlineRef.current = Date.now() + POLL_MAX_DURATION_MS;
        pollRef.current = setInterval(async () => {
            if (!txnIdRef.current || txnIdRef.current !== transactionId) {
                if (pollRef.current) clearInterval(pollRef.current);
                return;
            }
            if (Date.now() > pollDeadlineRef.current) {
                setError('Timed out waiting for DigiLocker authorization.');
                setStatus('failed');
                cleanup();
                return;
            }
            try {
                const res = await fetch(
                    `/api/leads/digilocker/status/${encodeURIComponent(transactionId)}`,
                    { cache: 'no-store' },
                );
                if (!res.ok) return;
                const json = await res.json();
                if (!json?.success) return;
                const s = json.data?.status;
                if (s === 'document_fetched' && json.data?.data) {
                    onResult(json.data.data);
                    setStatus('success');
                    cleanup();
                    // Best-effort: close the popup if it's still open.
                    try { popupRef.current?.close(); } catch {}
                    return;
                }
                if (s === 'failed' || s === 'expired') {
                    setError(`DigiLocker authorization ${s}.`);
                    setStatus('failed');
                    cleanup();
                    return;
                }
            } catch {
                // transient — keep polling
            }
        }, POLL_INTERVAL_MS);
    };

    const handleClick = async () => {
        if (disabled || status === 'initiating' || status === 'awaiting') return;
        if (!leadId) {
            setError('Please wait for the draft to initialize.');
            setStatus('failed');
            return;
        }

        setError(null);
        setFallbackUrl(null);
        setStatus('initiating');

        try {
            const res = await fetch('/api/leads/digilocker/initiate', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ leadId, phone: phone || undefined }),
            });
            const json = await res.json();
            if (!json.success) {
                setError(json.error?.message || 'Failed to start DigiLocker session');
                setStatus('failed');
                return;
            }

            const { transactionId, authorizationUrl } = json.data as {
                transactionId: string;
                authorizationUrl: string;
            };
            txnIdRef.current = transactionId;

            const popup = openPopup(authorizationUrl);
            popupRef.current = popup;

            if (!popup) {
                // Popup blocker kicked in — surface a fallback link the
                // user can click (preserves the user-gesture requirement
                // for most browsers).
                setFallbackUrl(authorizationUrl);
            }

            setStatus('awaiting');
            startPolling(transactionId);
        } catch {
            setError('Network error. Please try again.');
            setStatus('failed');
        }
    };

    const label =
        status === 'initiating' ? 'Starting...'
        : status === 'awaiting' ? 'Waiting for authorization...'
        : status === 'success' ? 'Aadhaar KYC ✓'
        : 'Aadhaar KYC';

    return (
        <div className="flex items-center gap-2">
            <button
                type="button"
                onClick={handleClick}
                disabled={disabled || status === 'initiating' || status === 'awaiting'}
                className={`flex items-center gap-2 px-5 py-2.5 rounded-xl font-bold text-sm shadow-sm transition-all disabled:opacity-60 disabled:cursor-not-allowed ${
                    status === 'success'
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : status === 'failed'
                            ? 'bg-red-50 text-red-700 border border-red-200 hover:bg-red-100'
                            : 'bg-white border border-gray-200 text-gray-800 hover:border-[#1D4ED8] hover:text-[#1D4ED8]'
                }`}
            >
                {status === 'initiating' || status === 'awaiting'
                    ? <Loader2 className="w-4 h-4 animate-spin" />
                    : status === 'success'
                        ? <CheckCircle2 className="w-4 h-4" />
                        : <ShieldCheck className="w-4 h-4" />}
                {label}
            </button>
            {fallbackUrl && status === 'awaiting' && (
                <a
                    href={fallbackUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs font-semibold text-[#1D4ED8] underline"
                >
                    Popup blocked — open link
                </a>
            )}
            {error && status === 'failed' && (
                <span className="text-xs text-red-600 max-w-[280px] truncate" title={error}>{error}</span>
            )}
        </div>
    );
}

// ─── Full Page Loader ───────────────────────────────────────────────────────

export function FullPageLoader() {
    return (
        <div className="min-h-screen flex items-center justify-center bg-[#F8F9FB]">
            <Loader2 className="w-10 h-10 animate-spin text-[#1D4ED8]" />
        </div>
    );
}
