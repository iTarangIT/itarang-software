import type { UploadCardValue } from "./FileUploadCard";
import type { DealerTypeValue } from "@/lib/dealer/dealer-type";
import type { OnboardingCompany } from "@/lib/trontek/companyChoice";

export type CompanyType =
  | "sole_proprietorship"
  | "partnership_firm"
  | "private_limited_firm"
  | "";

// E-202 — dealer business type, selected at Step 1. Distinct from CompanyType
// (legal structure). Values + labels live in @/lib/dealer/dealer-type; "" is the
// wizard's "nothing chosen yet" state, which the DB column never stores.
export type DealerType = DealerTypeValue | "";

export type VerificationState =
  | "idle"
  | "uploading"
  | "processing"
  | "verified"
  | "rejected"
  | "reupload";

export type UploadFileItem = {
  id: string;
  label: string;
  file: File | null;
  previewUrl: string | null;
  uploadedUrl?: string | null;
  /** Signed link to preview the upload without a login (ID 119). Never stored. */
  viewUrl?: string | null;
  storagePath?: string | null;
  bucketName?: string | null;
  /** ID 166-B: the original file name, kept with storagePath across visits. */
  fileName?: string | null;
  verificationState: VerificationState;
  progress: number;
  uploadedAt?: string;
};

export type ContactCard = {
  id: string;
  name: string;
  designation?: string;
  phone: string;
  landline?: string;
  email: string;
  age?: string;
  photo?: UploadFileItem | null;
  addressLine1?: string;
  city?: string;
  district?: string;
  state?: string;
  pinCode?: string;
};

export type CompanyStepData = {
  // E-410 — iTarang (default) or Trontek, with the Trontek executive's code.
  onboardingCompany: OnboardingCompany;
  executiveCode: string;
  /** Shown to the dealer only; the server resolves the code itself. */
  executiveName: string;
  companyName: string;
  companyAddress: string;
  companyType: CompanyType;
  // E-202 — New / Scrap / Both battery dealer.
  dealerType: DealerType;
  gstNumber: string;
  companyPanNumber: string;
  businessSummary?: string;
  gstCertificate?: UploadFileItem | null;
  companyPanFile?: UploadFileItem | null;
};

export type ComplianceStepData = {
  itr3Years: UploadFileItem | null;
  bankStatement3Months: UploadFileItem | null;
  undatedCheques: UploadFileItem | null;
  passportPhoto: UploadFileItem | null;
  udyamCertificate: UploadFileItem | null;
};

export type OwnershipBankingData = {
  ownerName: string;
  ownerPhone: string;
  ownerLandline?: string;
  ownerEmail: string;
  ownerAge?: string;
  // E-175 — owner's 12-digit Aadhaar number, matched against the Aadhaar used to
  // sign the onboarding agreement (Digio Aadhaar eSign).
  ownerAadhaarNumber?: string;
  ownerPhoto?: UploadFileItem | null;
  ownerAddressLine1?: string;
  ownerCity?: string;
  ownerDistrict?: string;
  ownerState?: string;
  ownerPinCode?: string;

  partnershipDeed: UploadFileItem | null;
  mouDocument: UploadFileItem | null;
  aoaDocument: UploadFileItem | null;

  partners: ContactCard[];
  directors: ContactCard[];

  bankName: string;
  accountNumber: string;
  ifsc: string;
  beneficiaryName: string;
  branch?: string;
  accountType?: "current" | "savings" | "od" | "";
};

export type FinanceData = {
  enableFinance: "yes" | "no" | "";
  financeContactPerson: string;
  financeContactPhone: string;
  financeContactEmail: string;
  financeRemarks: string;
};

export type AgreementStatus =
  | "not_generated"
  | "draft_ready"
  | "sent_for_signature"
  | "viewed"
  | "partially_signed"
  | "completed"
  | "expired"
  | "failed";

export type SigningMethod =
  | ""
  | "aadhaar_esign"
  | "electronic_signature";

export type AgreementParty = {
  name: string;
  designation: string;
  email: string;
  mobile: string;
  address: string;
  age?: string;
  signingMethod: SigningMethod;
};

export type SigningOrderKey =
  | "dealer"
  | "financier"
  | "itarang_1"
  | "itarang_2";

export type AgreementData = {
  agreementName: string;
  provider: string;
  agreementVersion: string;
  generatedDate: string;
  agreementStatus: AgreementStatus;

  dateOfSigning: string;
  mouDate: string;
  expiryDays: number;

  dealerLegalEntityName: string;
  authorizedSignatoryName: string;
  authorizedSignatoryEmail: string;
  authorizedSignatoryPhone: string;
  stampDutyState: string;

  dealerSignerName: string;
  dealerSignerDesignation: string;
  dealerSignerEmail: string;
  dealerSignerPhone: string;
  dealerSigningMethod: SigningMethod;

  salesManager: {
    /** users.id of the picked ISR / ASM / Sales Head (ID 66). */
    userId?: string;
    name: string;
    email: string;
    mobile: string;
    age?: string;
  };

  financierName: string;

  isOemFinancing: boolean;
  vehicleType: string;
  manufacturer: string;
  brand: string;
  statePresence: string;

  itarangSignatory1: AgreementParty;
  itarangSignatory2: AgreementParty;
  financierSignatory: AgreementParty;

  signingOrder: SigningOrderKey[];
  sequentialSigning: true;

  requestId: string;
  providerDocumentId: string;
  providerSigningUrl: string;
  providerRawResponse: string;
  lastActionTimestamp: string;
  signedAt: string;
  stampStatus: string;
  completionStatus: string;

  signedAgreementFile: UploadCardValue | null;
};

export type ReviewChecks = {
  confirmInfo: boolean;
  confirmDocs: boolean;
  agreeTerms: boolean;
};

export type DealerOnboardingState = {
  step: number;
  status:
  | "draft"
  | "in_progress"
  | "submitted"
  | "pending_sales_head"
  | "under_review"
  | "agreement_in_progress"
  | "agreement_completed"
  | "correction_requested"
  | "rejected"
  | "approved";
  lastSavedAt: string | null;
  dealerId: string;
  dealerDisplayName: string;
  // Set when an internal user (sales / admin) is completing the wizard on a
  // converted lead's behalf (BRD §0.13). Null for normal dealer self-service.
  internalApplicationId: string | null;
  // The dealer_onboarding_applications row this wizard autosaves to. Set for
  // EVERY draft (self-service or internal) once the first autosave succeeds, so
  // submit targets the exact row instead of a dealer_user_id fallback that
  // could pick the wrong draft when one user has several in progress (E-160).
  draftApplicationId: string | null;
  company: CompanyStepData;
  compliance: ComplianceStepData;
  ownership: OwnershipBankingData;
  finance: FinanceData;
  agreement: AgreementData;
  reviewChecks: ReviewChecks;
  errors: Record<string, string>;
};
