"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { TapSelect } from "@/components/asm-mobile/fields";
import { Modal } from "../Modal";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Dropdown } from "@/components/ui/select-dropdown";
import type { RegionsResponse } from "@/app/api/locations/regions/route";
import { BUSINESS_TYPE_OPTIONS } from "@/lib/leads/businessType";
import { CAMPAIGN_REQUIRED_MESSAGE, LEAD_ORIGIN_LABEL, LEAD_ORIGINS, campaignRequired } from "@/lib/leads/leadSourceVocab";
import { CampaignPicker } from "@/components/leads/CampaignPicker";

type Props = {
    open: boolean;
    onClose: () => void;
    onSuccess: () => void;
};

const INTEREST = [
    { key: "hot", label: "Hot" },
    { key: "warm", label: "Warm" },
    { key: "cold", label: "Cold" },
] as const;

export function CreateLeadModal({ open, onClose, onSuccess }: Props) {
    const [dealerName, setDealerName] = useState("");
    const [shopName, setShopName] = useState("");
    const [phone, setPhone] = useState("");
    // stateCode drives the dependent city list; the lead row stores the state
    // *name*, resolved at submit time from the loaded states list.
    const [stateCode, setStateCode] = useState("");
    const [city, setCity] = useState("");
    const [interest, setInterest] = useState<"hot" | "warm" | "cold" | "">("");
    // E-296 "Type of Business". "" = not set.
    const [businessType, setBusinessType] = useState("");
    // ID 81: where the dealer came from (fixed list). The door is automatic.
    const [origin, setOrigin] = useState("");
    // ID 81: the acquisition campaign — required for Trade event / Digital ad.
    const [campaignId, setCampaignId] = useState("");
    const [submitting, setSubmitting] = useState(false);
    // ID 196: "I'm at the shop now" — after the lead is created, log a
    // verified visit on it (camera photo + live location).
    const [atShop, setAtShop] = useState(false);
    const router = useRouter();

    // Canonical state + city reference lists (E-108/E-110/E-111). Loaded once
    // when the modal first opens and cached by React Query.
    // The cache holds the raw `{ success, data }` body: SalesFilterBar and
    // FunnelView share this key and store it that way, so unwrapping inside
    // queryFn put two shapes under one key (a sales-dashboard visit, then this
    // page, crashed on `regions.states.find`). `select` unwraps per observer.
    const { data: regions } = useQuery<{ data: RegionsResponse }, Error, RegionsResponse>({
        queryKey: ["locations-regions"],
        queryFn: async () => {
            const res = await fetch("/api/locations/regions", { cache: "no-store" });
            if (!res.ok) throw new Error("Failed to load states/cities");
            return res.json();
        },
        select: (json) => json.data,
        enabled: open,
        staleTime: 60 * 60 * 1000,
    });

    const stateOptions = (regions?.states ?? []).map((s) => ({
        value: s.code,
        label: s.name,
    }));
    const cityOptions = (
        stateCode ? regions?.citiesByState[stateCode] ?? [] : []
    ).map((c) => ({ value: c, label: c }));
    const stateName =
        regions?.states?.find((s) => s.code === stateCode)?.name ?? "";

    const reset = () => {
        setDealerName("");
        setShopName("");
        setPhone("");
        setStateCode("");
        setCity("");
        setInterest("");
        setBusinessType("");
        setOrigin("");
        setCampaignId("");
    };

    const handleClose = () => {
        if (submitting) return;
        onClose();
    };

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        const phoneDigits = phone.replace(/\D/g, "");
        if (dealerName.trim().length < 2) {
            toast.error("Enter the dealer name.");
            return;
        }
        if (phoneDigits.length !== 10) {
            toast.error("Enter a valid 10-digit phone number.");
            return;
        }
        // ID 81: required at creation — source cannot be added properly later.
        if (!city) {
            toast.error("Pick the city.");
            return;
        }
        if (!businessType) {
            toast.error("Pick the type of business.");
            return;
        }
        if (!origin) {
            toast.error("Pick how the dealer was found.");
            return;
        }
        if (campaignRequired(origin) && !campaignId) {
            toast.error(CAMPAIGN_REQUIRED_MESSAGE);
            return;
        }
        setSubmitting(true);
        try {
            const res = await fetch("/api/inside-sales/lead/create", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    dealer_name: dealerName.trim(),
                    shop_name: shopName.trim() || null,
                    phone: phoneDigits,
                    city,
                    state: stateName || null,
                    interest_level: interest || null,
                    business_type: businessType,
                    origin,
                    campaign_id: campaignId || null,
                }),
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json?.error?.message ?? "Failed to create lead");
            toast.success(
                json?.data?.owned_by_you
                    ? "Lead created — it is yours. Find it in your open leads."
                    : "Lead created. Find it in the Unassigned tab.",
            );
            if (json?.data?.business_type_saved === false) {
                toast.warning("Lead created, but business type wasn't saved. Set it on the lead page.");
            }
            const newId: string | undefined = json?.data?.id;
            const goVisit = atShop && json?.data?.owned_by_you && newId;
            reset();
            setAtShop(false);
            onSuccess();
            if (goVisit) router.push(`/visits/capture?lead=${encodeURIComponent(newId)}`);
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
            title="Create lead"
            subtitle="Adds a new dealer lead"
            width="md"
            closeOnBackdrop={!submitting}
            footer={
                <>
                    <Button type="button" variant="outline" onClick={handleClose} disabled={submitting}>Cancel</Button>
                    <Button type="button" onClick={submit} disabled={submitting}>
                        {submitting ? "Creating…" : "Create Lead"}
                    </Button>
                </>
            }
        >
            <form onSubmit={submit} className="space-y-4">
                <div>
                    <Label>Dealer name *</Label>
                    <Input value={dealerName} onChange={(e) => setDealerName(e.target.value)} className="mt-1" autoFocus />
                </div>
                <div>
                    <Label>Shop name</Label>
                    <Input value={shopName} onChange={(e) => setShopName(e.target.value)} className="mt-1" />
                </div>
                <div>
                    <Label>Phone *</Label>
                    <Input
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        inputMode="numeric"
                        placeholder="10-digit mobile"
                        className="mt-1"
                    />
                </div>
                <div className="grid grid-cols-2 gap-3">
                    <div>
                        <Label>State</Label>
                        <Dropdown
                            value={stateCode}
                            onChange={(v) => {
                                setStateCode(v);
                                // Reset city — its options depend on the state.
                                setCity("");
                            }}
                            options={stateOptions}
                            placeholder="Select state"
                            className="mt-1"
                        />
                    </div>
                    <div>
                        <Label>City *</Label>
                        <Dropdown
                            value={city}
                            onChange={setCity}
                            options={cityOptions}
                            placeholder={stateCode ? "Select city" : "Pick a state first"}
                            disabled={!stateCode}
                            className="mt-1"
                        />
                    </div>
                </div>
                <div>
                    <Label>Interest level</Label>
                    <TapSelect
                        className="mt-1 w-full rounded-md border border-gray-200 px-3 py-2 text-sm bg-white"
                        value={interest}
                        onChange={(e) => setInterest(e.target.value as "hot" | "warm" | "cold" | "")}
                    >
                        <option value="">—</option>
                        {INTEREST.map((i) => <option key={i.key} value={i.key}>{i.label}</option>)}
                    </TapSelect>
                </div>
                <div>
                    <Label>Type of business *</Label>
                    <TapSelect
                        className="mt-1 w-full rounded-md border border-gray-200 px-3 py-2 text-sm bg-white"
                        value={businessType}
                        onChange={(e) => setBusinessType(e.target.value)}
                    >
                        <option value="">Select…</option>
                        {BUSINESS_TYPE_OPTIONS.map((o) => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                        ))}
                    </TapSelect>
                </div>
                <div>
                    <Label>Found via *</Label>
                    <TapSelect
                        className="mt-1 w-full rounded-md border border-gray-200 px-3 py-2 text-sm bg-white"
                        value={origin}
                        onChange={(e) => setOrigin(e.target.value)}
                    >
                        <option value="">Select…</option>
                        {LEAD_ORIGINS.map((o) => (
                            <option key={o} value={o}>{LEAD_ORIGIN_LABEL[o]}</option>
                        ))}
                    </TapSelect>
                </div>
                <CampaignPicker origin={origin} value={campaignId} onChange={setCampaignId} />
                <label className="flex items-start gap-2 text-sm text-gray-700">
                    <input
                        type="checkbox"
                        checked={atShop}
                        onChange={(e) => setAtShop(e.target.checked)}
                        className="mt-0.5 h-4 w-4 rounded border-gray-300"
                    />
                    <span>
                        I&apos;m at the shop now
                        <span className="block text-xs text-gray-500">
                            Next, log the visit with a shop photo and your live location.
                        </span>
                    </span>
                </label>
            </form>
        </Modal>
    );
}
