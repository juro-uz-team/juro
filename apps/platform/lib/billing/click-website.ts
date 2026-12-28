/** CLICK issues an advance receipt for the single item configured on JURO's website service. */
export const clickWebsite = {
  serviceId: "117904",
  acquiringRateBps: 250,
  vatRateBps: 0,
  payerStatus: "NOT_VAT_PAYER",
  itemName: "juro.uz",
  classification: "10305008002000000",
  packageCode: "1514296",
} as const;

export function clickAdvanceReceipt(serviceId: string, orderType: string) {
  return serviceId === clickWebsite.serviceId && orderType === "SUBSCRIPTION";
}
