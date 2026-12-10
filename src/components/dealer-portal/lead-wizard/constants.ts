export const FINANCE_DOCUMENTS = [
    { key: 'aadhaar_front', label: 'Aadhaar Front', required: true },
    { key: 'aadhaar_back', label: 'Aadhaar Back', required: true },
    { key: 'pan_card', label: 'PAN Card', required: true },
    { key: 'passport_photo', label: 'Passport Size Photo', required: true },
    {
        key: 'address_proof',
        label: 'Address Proof',
        required: false,
        hint: 'Any document with the customer’s address.',
        hintTip: 'For example Aadhaar, passport, voter ID, driving licence, electricity/water/gas bill, bank passbook or rent agreement.',
    },
    { key: 'rc_copy', label: 'RC Copy', required: true },
    { key: 'bank_statement', label: 'Bank Statement', required: false },
    { key: 'cheque_1', label: 'Undated Cheque 1', required: false },
    { key: 'cheque_2', label: 'Undated Cheque 2', required: false },
    { key: 'cheque_3', label: 'Undated Cheque 3', required: false },
    { key: 'cheque_4', label: 'Undated Cheque 4', required: false },
    // 10 Dec 2026 — optional extras (src/lib/kyc/optional-extra-docs.ts): never
    // asked, never counted, never block Submit.
    { key: 'voter_id', label: 'Voter ID', required: false },
    { key: 'electricity_bill', label: 'Electricity Bill', required: false },
    { key: 'erickshaw_photo', label: 'E-rickshaw Image', required: false },
    { key: 'chassis_photo', label: 'Chassis Image', required: false },
    { key: 'battery_serial_photo', label: 'Battery Serial Number Image', required: false },
] as const;

export const CO_BORROWER_DOCS = [
    { key: 'aadhaar_front', label: 'Aadhaar Front', required: true },
    { key: 'aadhaar_back', label: 'Aadhaar Back', required: true },
    { key: 'pan_card', label: 'PAN Card', required: true },
    { key: 'passport_photo', label: 'Passport Photo', required: true },
    {
        key: 'address_proof',
        label: 'Address Proof',
        required: false,
        hint: 'Any document with the co-borrower’s address.',
        hintTip: 'For example Aadhaar, passport, voter ID, driving licence, electricity/water/gas bill, bank passbook or rent agreement.',
    },
    { key: 'bank_statement', label: 'Bank Statement', required: false },
    { key: 'cheque_1', label: 'Undated Cheque 1', required: false },
    { key: 'cheque_2', label: 'Undated Cheque 2', required: false },
    { key: 'cheque_3', label: 'Undated Cheque 3', required: false },
    { key: 'cheque_4', label: 'Undated Cheque 4', required: false },
    { key: 'rc_copy', label: 'RC Copy', required: false },
    // 10 Dec 2026 — optional extras (src/lib/kyc/optional-extra-docs.ts): never
    // asked, never counted, never block Submit.
    { key: 'voter_id', label: 'Voter ID', required: false },
    { key: 'electricity_bill', label: 'Electricity Bill', required: false },
    { key: 'erickshaw_photo', label: 'E-rickshaw Image', required: false },
    { key: 'chassis_photo', label: 'Chassis Image', required: false },
    { key: 'battery_serial_photo', label: 'Battery Serial Number Image', required: false },
] as const;

export const UPFRONT_DOCUMENTS = [
    { key: 'aadhaar_front', label: 'Aadhaar Front', required: true },
    { key: 'aadhaar_back', label: 'Aadhaar Back', required: true },
    { key: 'pan_card', label: 'PAN Card', required: true },
] as const;

export const INTEREST_LEVELS = [
    { value: 'hot', label: 'Hot', score: 90 },
    { value: 'warm', label: 'Warm', score: 60 },
    { value: 'cold', label: 'Cold', score: 30 },
] as const;

// 7 Dec 2026 — 'finance' is iTarang Finance (NBFC loan). 'other_finance' is
// the dealer-managed instalment plan (docs/other-finance-plan-v3.html): the
// dealer lends and collects, iTarang verifies the customer and keeps the EMI
// book. Offered to every dealer unless Admin switched Other Finance OFF for it
// (GET /api/dealer/other-finance/eligibility) — see OTHER_FINANCE_PAYMENT_METHOD.
export const PAYMENT_METHODS = [
    { value: 'finance', label: 'iTarang Finance' },
    { value: 'cash', label: 'Cash' },
    // 8 Dec 2026 — 'dealer_finance' ("Self Finance") merged into other_finance: one
    // feature, shown as "Other/Self Finance". Legacy rows keep the old value.
] as const;

export const OTHER_FINANCE_PAYMENT_METHOD = {
    value: 'other_finance',
    label: 'Other/Self Finance (you finance, iTarang verifies)',
} as const;

export const VEHICLE_OWNERSHIP_OPTIONS = [
    { value: 'self', label: 'Self' },
    { value: 'financed', label: 'Financed' },
    { value: 'company', label: 'Company' },
    { value: 'leased', label: 'Leased' },
    { value: 'family', label: 'Family' },
] as const;

export const VEHICLE_CATEGORIES = ['2W', '3W', '4W', '2-Wheeler', '3-Wheeler', '4-Wheeler'];

export function isFinanceMethod(method: string | null | undefined): boolean {
    return ['finance', 'other_finance', 'dealer_finance'].includes(method || '');
}

export function isCashMethod(method: string | null | undefined): boolean {
    return method === 'cash' || method === 'upfront';
}
