"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useAsmMobile } from "@/components/asm-mobile/useAsmMobile";
import { TapSelect } from "@/components/asm-mobile/fields";
import { Plus, Trash2 } from "lucide-react";
import { Modal } from "../Modal";
import { FileUploadField } from "../FileUploadField";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/ui/info-tip";
import { DEAL_CARD_QUESTIONS } from "@/lib/leads/dealCardRules";
import type { DealerOnboardedVerdict } from "@/lib/leads/dealerOnboardedRules";
import type {
    AssetType,
    CommercialsProductLine,
    LeadDetailCommercials,
    ProductMasterOption,
    ProductMasterResponse,
} from "@/lib/inside-sales/types";
import { buildQuotePreview } from "@/lib/inside-sales/quotePreview";

type Props = {
    open: boolean;
    onClose: () => void;
    leadId: string;
    currentCommercials: LeadDetailCommercials | null;
    onSuccess: () => void;
    /** ID 216: "Revise" on a rejected quote opens as a Quote revision. */
    initialEventType?: EventType;
};

const EVENT_TYPES = [
    { key: "brochure_share", label: "Brochure share" },
    { key: "quote_issue", label: "Quote issued" },
    { key: "quote_revision", label: "Quote revision" },
    { key: "terms_update", label: "Terms update" },
    { key: "final_terms", label: "Final terms" },
] as const;

type EventType = (typeof EVENT_TYPES)[number]["key"];

// ID 61: terms rows carry no price of their own — the server takes the
// dealer-approved quote's price. A price change is a Quote revision.
const TERMS_EVENTS: readonly EventType[] = ["terms_update", "final_terms"];

const ASSET_TYPES: { key: AssetType; label: string }[] = [
    { key: "battery", label: "Battery" },
    { key: "charger", label: "Charger" },
    { key: "paraphernalia", label: "Accessories" },
];

const assetLabel = (t: AssetType) =>
    ASSET_TYPES.find((a) => a.key === t)?.label ?? t;

const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;

export function UpdateCommercialsModal({ open, onClose, leadId, currentCommercials, onSuccess, initialEventType }: Props) {
    const [eventType, setEventType] = useState<EventType>(initialEventType ?? "quote_issue");
    // E-322 (ID 73): dealer payment terms are a pick list; any credit sends the
    // quote for approval. Customer finance is the END customer's NBFC need.
    // Warranty and delivery are the admin's standard terms — shown, not typed.
    const [payTerms, setPayTerms] = useState<"cash" | "credit" | "">(
        (currentCommercials?.dealer_payment_terms as "cash" | "credit" | null) ?? "",
    );
    const [creditDays, setCreditDays] = useState(
        currentCommercials?.credit_days != null ? String(currentCommercials.credit_days) : "",
    );
    // ID 172: the deal card — onboarding fee, batteries and finance files per
    // month. Finance files replace the old Customer finance Yes / No. Prefilled
    // from the current quote; once locked (CEO approved / dealer said yes) the
    // server keeps the locked values and only the Sales Head changes them.
    const prevCard = currentCommercials?.deal_card ?? null;
    const [fee, setFee] = useState(prevCard ? String(prevCard.onboarding_fee) : "");
    const [feeWaivedReason, setFeeWaivedReason] = useState(prevCard?.fee_waived_reason ?? "");
    const [batteriesPerMonth, setBatteriesPerMonth] = useState(prevCard ? String(prevCard.batteries_per_month) : "");
    const [financeFiles, setFinanceFiles] = useState(prevCard ? String(prevCard.finance_files_per_month) : "");
    const cardLocked = currentCommercials?.deal_card_locked ?? null;
    // ID 186 (18 Oct): the card is shown for every dealer. The server says
    // whether THIS user must fill it (dealCardRequired): always for a brand-new
    // dealer; for an onboarded dealer optional for ISR, ASM, Sales Head. Until
    // it answers, treat it as required. A card that is started must be complete
    // either way. The server decides again on save.
    const [onboarded, setOnboarded] = useState<DealerOnboardedVerdict | null>(null);
    const [cardRequired, setCardRequired] = useState(true);
    const cardStarted = [fee, batteriesPerMonth, financeFiles].some((v) => v.trim() !== "");
    const [standardTerms, setStandardTerms] = useState<{ warranty: string; delivery: string } | null>(null);
    const [quoteUrl, setQuoteUrl] = useState(currentCommercials?.quote_document_url ?? "");
    const [quoteFileName, setQuoteFileName] = useState("");
    const [brochureUrl, setBrochureUrl] = useState(currentCommercials?.brochure_url ?? "");
    const [brochureFileName, setBrochureFileName] = useState("");
    const [dealNotes, setDealNotes] = useState(currentCommercials?.deal_notes ?? "");
    const [notes, setNotes] = useState("");
    const phone = useAsmMobile();
    const [submitting, setSubmitting] = useState(false);

    // ── Product line-items (E-128) ─────────────────────────────────────────
    const [lines, setLines] = useState<CommercialsProductLine[]>(
        currentCommercials?.product_lines ?? [],
    );
    const [products, setProducts] = useState<ProductMasterResponse | null>(null);
    const [productsState, setProductsState] = useState<"idle" | "loading" | "error">("idle");
    const [pickAssetType, setPickAssetType] = useState<AssetType>("battery");
    const [pickProductId, setPickProductId] = useState("");
    const [pickQty, setPickQty] = useState("1");

    // Load the product master once, when the modal first opens. A ref guards
    // against re-fetching — note we deliberately do NOT use a cancellation
    // flag here: the setState it triggers would re-run this effect, run the
    // prior cleanup, and cancel its own still-in-flight request.
    // The standard terms this quote will carry (read-only for reps).
    useEffect(() => {
        if (!open || standardTerms) return;
        (async () => {
            try {
                const res = await fetch("/api/admin/settings/quotation-terms");
                const json = await res.json();
                if (res.ok && json?.success) {
                    setStandardTerms({
                        warranty: json.data.settings.warranty,
                        delivery: json.data.settings.delivery,
                    });
                }
            } catch {
                // Display only — the server stamps the terms either way.
            }
        })();
    }, [open, standardTerms]);

    // ID 186: must this user fill the card, and is the dealer already
    // onboarded (information)? The server decides again on save.
    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        (async () => {
            try {
                const res = await fetch(`/api/inside-sales/lead/${encodeURIComponent(leadId)}/commercials`);
                const json = await res.json();
                if (!cancelled && res.ok && json?.success) {
                    setOnboarded(json.data.dealer_onboarded ?? null);
                    setCardRequired(json.data.deal_card_required !== false);
                }
            } catch {
                // The card stays required; the server decides on save.
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [open, leadId]);

    const productsRequested = useRef(false);
    useEffect(() => {
        if (!open || productsRequested.current) return;
        productsRequested.current = true;
        setProductsState("loading");
        (async () => {
            try {
                const res = await fetch("/api/inside-sales/products");
                const json = await res.json();
                if (!res.ok || !json?.success) {
                    throw new Error(json?.error?.message ?? "Failed to load products");
                }
                setProducts(json.data as ProductMasterResponse);
                setProductsState("idle");
            } catch {
                setProductsState("error");
                productsRequested.current = false; // allow a retry on reopen
            }
        })();
    }, [open]);

    const options: ProductMasterOption[] = useMemo(
        () => (products ? products[pickAssetType] : []),
        [products, pickAssetType],
    );
    const pickedOption = options.find((o) => o.id === pickProductId) ?? null;
    const linesSubtotal = lines.reduce(
        (sum, l) => sum + (l.unit_price != null ? l.unit_price * l.quantity : 0),
        0,
    );
    // The list price beside each unit price (reference only — never the OEM
    // price) and the GST / total incl. GST the dealer will see on the quote.
    const optionFor = (l: CommercialsProductLine) =>
        products?.[l.asset_type]?.find((o) => o.id === l.product_id) ?? null;
    const preview = buildQuotePreview(lines, (l) => optionFor(l)?.gst_rate_pct);

    const handleClose = () => {
        if (submitting) return;
        onClose();
    };

    const addLine = () => {
        if (!pickedOption) {
            toast.error("Pick a product to add.");
            return;
        }
        const qty = Math.floor(Number(pickQty));
        if (!Number.isFinite(qty) || qty < 1) {
            toast.error("Enter a valid quantity.");
            return;
        }
        setLines((prev) => {
            const idx = prev.findIndex(
                (l) => l.asset_type === pickAssetType && l.product_id === pickedOption.id,
            );
            if (idx >= 0) {
                const next = [...prev];
                next[idx] = { ...next[idx], quantity: next[idx].quantity + qty };
                return next;
            }
            return [
                ...prev,
                {
                    asset_type: pickAssetType,
                    product_id: pickedOption.id,
                    product_name: pickedOption.label,
                    model_id: pickedOption.model_id,
                    unit_price: pickedOption.unit_price,
                    quantity: qty,
                },
            ];
        });
        setPickProductId("");
        setPickQty("1");
    };

    const removeLine = (assetType: AssetType, productId: string) => {
        setLines((prev) =>
            prev.filter((l) => !(l.asset_type === assetType && l.product_id === productId)),
        );
    };

    // Per-product price override (E-168). The product master pre-fills unit_price,
    // but the rep can adjust it per deal; the sum of (price × qty) is the total.
    const setLinePrice = (assetType: AssetType, productId: string, raw: string) => {
        const next = raw.trim() === "" ? null : Number(raw);
        setLines((prev) =>
            prev.map((l) =>
                l.asset_type === assetType && l.product_id === productId
                    ? { ...l, unit_price: next != null && Number.isFinite(next) ? next : null }
                    : l,
            ),
        );
    };

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        const isQuote = eventType === "quote_issue" || eventType === "quote_revision";
        const days = Number(creditDays);
        if (isQuote && !payTerms) {
            toast.error("Choose the dealer payment terms — Cash or Credit.");
            return;
        }
        if (isQuote && payTerms === "credit" && !(Number.isInteger(days) && days >= 1 && days <= 180)) {
            toast.error("Enter the credit period in days (1–180).");
            return;
        }
        // ID 172: a quote states the deal card — ID 186 (16 Oct): optional for
        // ISR / ASM / Sales Head (left empty = no card), but a started card is
        // checked in full.
        const feeN = Number(fee);
        const batN = Number(batteriesPerMonth);
        const finN = Number(financeFiles);
        const sendCard = isQuote && (cardRequired || cardStarted);
        if (sendCard) {
            if (fee.trim() === "" || !Number.isFinite(feeN) || feeN < 0) {
                toast.error("Enter the onboarding fee (₹, 0 if waived).");
                return;
            }
            if (feeN === 0 && feeWaivedReason.trim().length < 5) {
                toast.error("The onboarding fee is 0 — say why it is waived.");
                return;
            }
            if (!(Number.isInteger(batN) && batN >= 1)) {
                toast.error("Enter the batteries per month the dealer will buy after the first order (1 or more).");
                return;
            }
            if (financeFiles.trim() === "" || !(Number.isInteger(finN) && finN >= 0)) {
                toast.error("Enter the finance files per month (0 if none).");
                return;
            }
        }
        setSubmitting(true);
        try {
            const body: Record<string, unknown> = { event_type: eventType };
            const isTerms = TERMS_EVENTS.includes(eventType);
            // Final price is the product roll-up — no separate manual field.
            // Terms events send no price or lines (ID 61).
            if (!isTerms && linesSubtotal > 0) body.final_price = linesSubtotal;
            if (eventType !== "brochure_share") {
                // Terms events keep the quote's payment terms (server-side);
                // only customer finance can change there.
                body.terms = {
                    dealer_payment_terms: payTerms || "cash",
                    credit_days: payTerms === "credit" ? days : null,
                    // ID 172: derived on the server from finance files / month.
                    // ID 186: with no card on this quote, keep the quote's.
                    customer_finance: prevCard
                        ? prevCard.finance_files_per_month > 0
                        : (currentCommercials?.customer_finance ?? null),
                };
            }
            if (sendCard) {
                body.deal_card = {
                    onboarding_fee: feeN,
                    fee_waived_reason: feeN === 0 ? feeWaivedReason.trim() : null,
                    batteries_per_month: batN,
                    finance_files_per_month: finN,
                };
            }
            if (quoteUrl) body.quote_document_url = quoteUrl;
            if (brochureUrl) body.brochure_url = brochureUrl;
            if (dealNotes) body.deal_notes = dealNotes;
            if (!isTerms && lines.length) body.product_lines = lines;
            if (notes) body.notes = notes;

            const res = await fetch(`/api/inside-sales/lead/${encodeURIComponent(leadId)}/commercials`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json?.error?.message ?? "Couldn't save the quote. Try again.");
            // E-226 — a quote either went to the dealer just now or is waiting
            // on the CEO, and which one it is changes what the rep does next.
            // Saying only "saved" leaves them to guess.
            const version = `v${(currentCommercials?.version_no ?? 0) + 1}`;
            if (json?.data?.auto_approved) {
                toast.success(`Quote ${version} saved, approved and sent.`);
            } else if (json?.data?.approval_status === "pending" && json?.data?.terms_hold) {
                toast.success(`Quote ${version} saved. Credit terms need CEO approval.`);
            } else if (json?.data?.approval_status === "pending") {
                toast.success(`Quote ${version} saved. Waiting for CEO approval.`);
            } else {
                toast.success(`Commercials ${version} saved.`);
            }
            onSuccess();
        } catch (err) {
            toast.error((err as Error).message);
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <Modal
            open={open}
            onClose={handleClose}
            title="Update quote"
            subtitle={
                currentCommercials
                    ? `Current: version ${currentCommercials.version_no} · ${EVENT_TYPES.find((e) => e.key === currentCommercials.event_type)?.label ?? currentCommercials.event_type}`
                    : "First quote"
            }
            width="lg"
            closeOnBackdrop={!submitting}
            footer={
                <>
                    {phone && lines.length > 0 && !TERMS_EVENTS.includes(eventType) ? (
                        <span className="self-center text-xs text-gray-600">
                            Total incl. GST
                            <b className="block text-lg leading-tight text-[#02314e]">{inr(preview.total)}</b>
                        </span>
                    ) : (
                        <Button type="button" variant="outline" onClick={handleClose} disabled={submitting}>Cancel</Button>
                    )}
                    <Button type="button" onClick={submit} disabled={submitting}>
                        {submitting ? "Saving…" : "Save new version"}
                    </Button>
                </>
            }
        >
            <form onSubmit={submit} className="space-y-4">
                <div>
                    <Label>Update type</Label>
                    <TapSelect
                        className="mt-1 w-full rounded-md border border-gray-200 px-3 py-2 text-sm bg-white"
                        value={eventType}
                        onChange={(e) => setEventType(e.target.value as EventType)}
                    >
                        {EVENT_TYPES.map((e) => <option key={e.key} value={e.key}>{e.label}</option>)}
                    </TapSelect>
                </div>
                {TERMS_EVENTS.includes(eventType) && (
                    <p className="rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-xs text-blue-800">
                        {eventType === "final_terms" ? (
                            <>
                                Uses the price of the quote the dealer approved.{" "}
                                <InfoTip>To change the price, choose Quote revision. A revision needs approval again.</InfoTip>
                            </>
                        ) : (
                            "Terms updates keep the latest quote's price. To change the price, create a Quote revision."
                        )}
                    </p>
                )}
                {/* ── Products (E-128/E-168) — the card drives the deal total ─ */}
                <div className={`rounded-lg border border-gray-200 bg-gray-50/60 p-3 space-y-3 ${TERMS_EVENTS.includes(eventType) ? "hidden" : ""}`}>
                    <div className="flex items-center justify-between">
                        <Label className="!mb-0">Products</Label>
                        <span className="text-xs text-gray-500">
                            {lines.length} item{lines.length === 1 ? "" : "s"}
                        </span>
                    </div>

                    {productsState === "error" ? (
                        <p className="text-sm text-red-600">
                            Couldn&apos;t load products. Describe them in Deal notes below, then save.
                        </p>
                    ) : (
                        <div className="flex flex-wrap items-end gap-2">
                            <div className="w-32">
                                <Label className="text-[11px]">Type</Label>
                                <TapSelect
                                    className="mt-1 w-full rounded-md border border-gray-200 px-2 py-2 text-sm bg-white"
                                    value={pickAssetType}
                                    onChange={(e) => {
                                        setPickAssetType(e.target.value as AssetType);
                                        setPickProductId("");
                                    }}
                                >
                                    {ASSET_TYPES.map((a) => (
                                        <option key={a.key} value={a.key}>{a.label}</option>
                                    ))}
                                </TapSelect>
                            </div>
                            <div className="flex-1 min-w-[180px]">
                                <Label className="text-[11px]">Product</Label>
                                <TapSelect
                                    className="mt-1 w-full rounded-md border border-gray-200 px-2 py-2 text-sm bg-white"
                                    value={pickProductId}
                                    onChange={(e) => setPickProductId(e.target.value)}
                                    disabled={productsState === "loading" || !products}
                                >
                                    <option value="">
                                        {productsState === "loading"
                                            ? "Loading…"
                                            : options.length
                                              ? "Select a product"
                                              : "No products available"}
                                    </option>
                                    {options.map((o) => (
                                        <option key={o.id} value={o.id}>
                                            {o.label}
                                            {o.detail ? ` · ${o.detail}` : ""}
                                            {o.list_price != null ? ` · list ${inr(o.list_price)}` : ""}
                                        </option>
                                    ))}
                                </TapSelect>
                            </div>
                            <div className="w-20">
                                <Label className="text-[11px]">Qty</Label>
                                <Input
                                    type="number"
                                    min={1}
                                    value={pickQty}
                                    onChange={(e) => setPickQty(e.target.value)}
                                    className="mt-1"
                                />
                            </div>
                            <Button type="button" variant="outline" onClick={addLine} disabled={!pickedOption} className="gap-1.5">
                                <Plus className="h-4 w-4" />
                                Add
                            </Button>
                        </div>
                    )}

                    {lines.length > 0 && (
                        <ul className="space-y-1.5">
                            {lines.map((ln) => (
                                <li
                                    key={`${ln.asset_type}-${ln.product_id}`}
                                    className="m-line flex items-center gap-2 rounded-md border border-gray-200 bg-white px-3 py-2 text-sm"
                                >
                                    <span className="shrink-0 rounded bg-gray-100 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-gray-600">
                                        {assetLabel(ln.asset_type)}
                                    </span>
                                    <span className="flex-1 truncate font-medium text-gray-900">
                                        {ln.product_name}
                                        {ln.model_id ? (
                                            <span className="ml-1.5 text-xs font-normal text-gray-400">
                                                {ln.model_id}
                                            </span>
                                        ) : null}
                                    </span>
                                    <span className="shrink-0 tabular-nums text-gray-700">× {ln.quantity}</span>
                                    <span
                                        className="w-24 shrink-0 text-right text-xs tabular-nums text-gray-500"
                                        title="List price — for reference"
                                    >
                                        {optionFor(ln)?.list_price != null ? `List ${inr(optionFor(ln)!.list_price!)}` : "No list price"}
                                        {/* 25 Nov item 3: a reopened quote shows today's list price; say when it moved. */}
                                        {ln.list_price != null &&
                                            optionFor(ln)?.list_price != null &&
                                            Number(ln.list_price) !== Number(optionFor(ln)!.list_price) && (
                                                <span className="block text-[10px] font-medium text-amber-700">
                                                    was {inr(Number(ln.list_price))}
                                                </span>
                                            )}
                                    </span>
                                    <div className="flex shrink-0 items-center gap-1">
                                        <span className="text-xs text-gray-400">₹</span>
                                        <Input
                                            type="number"
                                            min={0}
                                            value={ln.unit_price ?? ""}
                                            onChange={(e) =>
                                                setLinePrice(ln.asset_type, ln.product_id, e.target.value)
                                            }
                                            placeholder="price"
                                            aria-label={`Unit price for ${ln.product_name}`}
                                            className="h-8 w-24 text-right"
                                        />
                                    </div>
                                    <span className="w-24 shrink-0 text-right tabular-nums font-medium text-gray-900">
                                        {ln.unit_price != null
                                            ? inr(ln.unit_price * ln.quantity)
                                            : "—"}
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => removeLine(ln.asset_type, ln.product_id)}
                                        aria-label={`Remove ${ln.product_name}`}
                                        className="shrink-0 rounded p-0.5 text-gray-400 hover:bg-gray-100 hover:text-red-600"
                                    >
                                        <Trash2 className="h-4 w-4" />
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                    {lines.length > 0 && (
                        <div className="ml-auto w-full max-w-xs space-y-1 border-t border-gray-200 pt-2 text-sm">
                            <div className="flex items-center justify-between">
                                <span className="text-gray-500">Sub-total (final price, ex-GST)</span>
                                <span className="tabular-nums text-gray-900">{inr(preview.subTotal)}</span>
                            </div>
                            <div className="flex items-center justify-between">
                                <span className="text-gray-500">GST</span>
                                <span className="tabular-nums text-gray-900">{inr(preview.gstTotal)}</span>
                            </div>
                            <div className="flex items-center justify-between">
                                <span className="font-medium text-gray-700">Total incl. GST</span>
                                <span className="text-base font-semibold tabular-nums text-gray-900">{inr(preview.total)}</span>
                            </div>
                            {preview.hasUnpriced && (
                                <p className="text-xs text-amber-700">A line has no unit price yet — it is not in the total.</p>
                            )}
                            {preview.hasUnsetGst && (
                                <p className="text-xs text-amber-700">A product has no GST rate set — its GST is not included.</p>
                            )}
                        </div>
                    )}
                </div>

                {eventType !== "brochure_share" && (
                <div className="grid grid-cols-2 gap-3">
                    <div>
                        <Label>Dealer payment terms</Label>
                        <TapSelect
                            className="mt-1 w-full rounded-md border border-gray-200 px-3 py-2 text-sm bg-white disabled:bg-gray-50"
                            value={payTerms}
                            disabled={TERMS_EVENTS.includes(eventType)}
                            onChange={(e) => setPayTerms(e.target.value as "cash" | "credit" | "")}
                        >
                            <option value="">— choose —</option>
                            <option value="cash">Cash</option>
                            <option value="credit">Credit</option>
                        </TapSelect>
                        {TERMS_EVENTS.includes(eventType) && (
                            <p className="mt-1 text-[11px] text-gray-500">From the quote. To change, create a Quote revision.</p>
                        )}
                    </div>
                    <div>
                        <Label>Credit period (days)</Label>
                        <Input
                            type="number"
                            min={1}
                            max={180}
                            value={creditDays}
                            disabled={payTerms !== "credit" || TERMS_EVENTS.includes(eventType)}
                            onChange={(e) => setCreditDays(e.target.value)}
                            placeholder={payTerms === "credit" ? "e.g. 30" : "Cash — no credit"}
                            className="mt-1"
                        />
                    </div>
                    <div className="col-span-2 text-xs text-gray-600">
                        <Label>Warranty &amp; delivery (standard)</Label>
                        <p className="mt-1">{standardTerms?.warranty ?? "Loading…"}</p>
                        <p>{standardTerms?.delivery ?? ""}</p>
                    </div>
                    {payTerms === "credit" && !TERMS_EVENTS.includes(eventType) && (
                        <p className="col-span-2 rounded-lg border border-amber-100 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                            Credit terms always need CEO approval — this quote will wait in the approval queue.
                        </p>
                    )}
                </div>
                )}

                {/* ── ID 172 / 186: Deal card — every dealer; optional for ISR, ASM, Sales Head ─ */}
                {(eventType === "quote_issue" || eventType === "quote_revision") && (
                    <div className="rounded-lg border border-indigo-100 bg-indigo-50/40 p-3 space-y-3">
                        <div className="flex items-center justify-between">
                            <Label className="!mb-0">Deal card</Label>
                            <span className="text-[11px] text-gray-500">
                                {cardRequired
                                    ? onboarded && !onboarded.onboarded
                                        ? "Required for a new dealer · the CEO sees it on the approval"
                                        : "Required · the CEO sees it on the approval"
                                    : "Optional · leave all three empty to skip, or fill all three"}
                            </span>
                        </div>
                        {onboarded?.onboarded && (
                            <p className="rounded-md border border-gray-100 bg-white px-2 py-1.5 text-[11px] text-gray-600">
                                Dealer already onboarded: {onboarded.reason}
                            </p>
                        )}
                        {cardLocked && (
                            <p className="rounded-md border border-amber-100 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-800">
                                Locked — {cardLocked === "ceo" ? "the CEO approved" : "the dealer said yes to"} an earlier version.
                                This quote keeps these numbers; only the Sales Head can change them.
                            </p>
                        )}
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                            <div>
                                <Label className="text-[11px]">Onboarding fee (₹)</Label>
                                <Input
                                    type="number"
                                    min={0}
                                    value={fee}
                                    disabled={!!cardLocked}
                                    onChange={(e) => setFee(e.target.value)}
                                    placeholder="0 if waived"
                                    className="mt-1"
                                />
                                <p className="mt-1 text-[11px] text-gray-500">{DEAL_CARD_QUESTIONS.onboarding_fee}</p>
                            </div>
                            <div>
                                <Label className="text-[11px]">Batteries / month after the first order</Label>
                                <Input
                                    type="number"
                                    min={1}
                                    value={batteriesPerMonth}
                                    disabled={!!cardLocked}
                                    onChange={(e) => setBatteriesPerMonth(e.target.value)}
                                    className="mt-1"
                                />
                                <p className="mt-1 text-[11px] text-gray-500">{DEAL_CARD_QUESTIONS.batteries_per_month}</p>
                            </div>
                            <div>
                                <Label className="text-[11px]">Finance files / month</Label>
                                <Input
                                    type="number"
                                    min={0}
                                    value={financeFiles}
                                    disabled={!!cardLocked}
                                    onChange={(e) => setFinanceFiles(e.target.value)}
                                    placeholder="0 if none"
                                    className="mt-1"
                                />
                                <p className="mt-1 text-[11px] text-gray-500">{DEAL_CARD_QUESTIONS.finance_files_per_month}</p>
                            </div>
                        </div>
                        {fee.trim() !== "" && Number(fee) === 0 && (
                            <div>
                                <Label className="text-[11px]">Why waived?</Label>
                                <Input
                                    value={feeWaivedReason}
                                    disabled={!!cardLocked}
                                    onChange={(e) => setFeeWaivedReason(e.target.value)}
                                    placeholder="e.g. strategic dealer, large first order"
                                    className="mt-1"
                                />
                            </div>
                        )}
                        <p className="text-[11px] text-gray-500">
                            The onboarding fee prints on the dealer&apos;s quotation; the two monthly estimates stay internal.
                        </p>
                    </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                    <FileUploadField
                        label="Quote document"
                        value={quoteUrl ?? ""}
                        fileName={quoteFileName}
                        folder="commercials"
                        disabled={submitting}
                        onChange={(url, name) => {
                            setQuoteUrl(url);
                            setQuoteFileName(name);
                        }}
                    />
                    <FileUploadField
                        label="Brochure"
                        value={brochureUrl ?? ""}
                        fileName={brochureFileName}
                        folder="commercials"
                        disabled={submitting}
                        onChange={(url, name) => {
                            setBrochureUrl(url);
                            setBrochureFileName(name);
                        }}
                    />
                </div>

                <div>
                    <Label className="flex items-center gap-1">
                        Deal notes
                        <InfoTip>Extra product or quantity details for onboarding.</InfoTip>
                    </Label>
                    <textarea
                        className="mt-1 w-full rounded-md border border-gray-200 px-3 py-2 text-sm min-h-[64px]"
                        value={dealNotes ?? ""}
                        onChange={(e) => setDealNotes(e.target.value)}
                        placeholder="Any context not captured by the product list above"
                    />
                    {/*
                      * This field prints on the quotation PDF the dealer
                      * receives. It reads as an internal field and is not one,
                      * and the only thing standing between an internal remark
                      * and a dealer's inbox is the author knowing that.
                      */}
                    <p className="mt-1 text-[11px] text-amber-700">
                        Printed on the dealer&apos;s quote. Put internal remarks in Internal notes below.
                    </p>
                </div>
                <div>
                    <Label>Internal notes</Label>
                    <textarea
                        className="mt-1 w-full rounded-md border border-gray-200 px-3 py-2 text-sm min-h-[48px]"
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                    />
                </div>
            </form>
        </Modal>
    );
}
