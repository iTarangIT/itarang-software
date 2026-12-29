import { ITARANG_GSTINS } from "@/lib/leads/gstin";

/** iTarang as printed on Other/Self Finance receipts and statements: the dealer agreement's name, address and GSTIN. */
export const ITARANG_COMPANY = {
  name: "iTarang Technologies LLP",
  address: ["B103, Business Zone, Tower B, Nirvana Country,", "Gurugram - 122018, Haryana"],
  gstin: ITARANG_GSTINS[0],
  email: "it@itarang.com",
} as const;
