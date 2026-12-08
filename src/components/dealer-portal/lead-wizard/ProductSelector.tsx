'use client';

// Cascading product picker for the dealer new-lead form's "Product Details"
// card: Asset Type -> Product Category. The exact product (Product Type) is
// no longer chosen here (8 Dec 2026) — it is picked on Step 4 / Step 5 with
// the cart. Self-contained — owns its own categories fetching, scoped by the
// chosen asset kind. `product_id` / `product_name` stay in the value shape so
// a lead loaded for editing keeps whatever product it already has.

import { useEffect, useState } from 'react';
import { Dropdown } from './shared';

export type AssetKind = 'battery' | 'charger' | 'paraphernalia';

export type ProductSelectorValue = {
    asset_type: '' | AssetKind;
    category_id: string;        // productCategories UUID
    category_slug: string;      // '2w' | '3w' | '4w'
    category_name: string;      // display label, e.g. "3W"
    is_vehicle_category: boolean;
    product_id: string;         // products UUID
    product_name: string;       // selected product display name
};

export const EMPTY_PRODUCT_SELECTION: ProductSelectorValue = {
    asset_type: '',
    category_id: '',
    category_slug: '',
    category_name: '',
    is_vehicle_category: false,
    product_id: '',
    product_name: '',
};

const ASSET_KINDS: { value: AssetKind; label: string }[] = [
    { value: 'battery', label: 'Battery' },
    { value: 'charger', label: 'Charger' },
    { value: 'paraphernalia', label: 'Paraphernalia' },
];

interface CategoryOption {
    id: string;
    name: string;
    slug: string;
    isVehicleCategory: boolean;
    available_count: number;
}

interface ProductSelectorProps {
    value: ProductSelectorValue;
    onChange: (next: ProductSelectorValue) => void;
    errors?: { category?: string };
}

export default function ProductSelector({ value, onChange, errors }: ProductSelectorProps) {
    // The fetched list is tagged with the asset kind it belongs to. The list
    // actually rendered is *derived* from it (see below) — so switching the
    // asset type instantly shows an empty list (no stale data) without a
    // synchronous setState inside the effect.
    const [catData, setCatData] = useState<{ assetType: string; rows: CategoryOption[] }>({
        assetType: '',
        rows: [],
    });

    // Categories scoped to the chosen asset kind. AbortController discards the
    // response of a superseded fetch when the dealer flips the asset type fast.
    useEffect(() => {
        if (!value.asset_type) return;
        const ac = new AbortController();
        const at = value.asset_type;
        fetch(`/api/dealer/leads/categories?assetType=${at}`, { signal: ac.signal })
            .then(r => r.json())
            .then(d => {
                if (!ac.signal.aborted) {
                    setCatData({ assetType: at, rows: d?.success ? d.data ?? [] : [] });
                }
            })
            .catch(e => {
                if (e?.name !== 'AbortError' && !ac.signal.aborted) {
                    setCatData({ assetType: at, rows: [] });
                }
            });
        return () => ac.abort();
    }, [value.asset_type]);

    // Derived view state — empty until the matching fetch resolves, so the
    // dropdown never shows data belonging to a different asset kind.
    const categoriesReady = !!value.asset_type && catData.assetType === value.asset_type;
    const categories = categoriesReady ? catData.rows : [];
    const loadingCategories = !!value.asset_type && !categoriesReady;

    // ─── Cascade change handlers — always emit a fresh object ───────────────
    const handleAssetTypeChange = (next: string) => {
        // Changing the asset kind clears everything downstream.
        onChange({
            ...EMPTY_PRODUCT_SELECTION,
            asset_type: (ASSET_KINDS.some(k => k.value === next) ? next : '') as '' | AssetKind,
        });
    };

    const handleCategoryChange = (slug: string) => {
        const cat = categories.find(c => c.slug === slug);
        // Changing the category clears any product the lead already carried.
        onChange({
            ...value,
            category_slug: cat?.slug ?? slug,
            category_id: cat?.id ?? '',
            category_name: cat?.name ?? '',
            is_vehicle_category: cat?.isVehicleCategory ?? false,
            product_id: '',
            product_name: '',
        });
    };

    // ─── Field blocks ──────────────────────────────────────────────────────
    const assetTypeField = (
        <div className="space-y-2">
            <label className="text-sm font-bold text-gray-900 px-1">
                Asset Type <span className="text-red-500">*</span>
            </label>
            <Dropdown
                value={value.asset_type}
                onChange={handleAssetTypeChange}
                options={ASSET_KINDS.map(k => ({ value: k.value, label: k.label }))}
                placeholder="Select asset type"
            />
        </div>
    );

    const categoryField = (
        <div className="space-y-2">
            <label className="text-sm font-bold text-gray-900 px-1">
                Product Category <span className="text-red-500">*</span>
            </label>
            <Dropdown
                value={value.category_slug}
                onChange={handleCategoryChange}
                disabled={!value.asset_type}
                error={!!errors?.category}
                placeholder={
                    !value.asset_type
                        ? 'Select an asset type first'
                        : loadingCategories
                            ? 'Loading…'
                            : categories.length === 0
                                ? 'No inventory available for this asset type'
                                : 'Select from Current Inventory'
                }
                options={categories.map(c => ({
                    value: c.slug,
                    label: `${c.name}${typeof c.available_count === 'number' ? ` (${c.available_count} in stock)` : ''}`,
                }))}
            />
            {errors?.category && <p className="text-[10px] text-red-500 font-bold px-1">{errors.category}</p>}
        </div>
    );

    // ─── Layout ────────────────────────────────────────────────────────────
    return (
        <div className="space-y-6">
            {assetTypeField}
            {categoryField}
        </div>
    );
}
