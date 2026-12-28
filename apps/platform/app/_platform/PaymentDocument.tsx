"use client";

import { useEffect, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { isPaymentPage } from "../../lib/platform/routing";

/** A soft navigation would keep the previous page's scripts and content security policy. */
export function PaymentDocument({ payment, children }: { payment: boolean | null; children: ReactNode }) {
  const [initialPayment] = useState(payment);
  const pathname = usePathname();
  const needsDocument = initialPayment !== null && initialPayment !== isPaymentPage(pathname);
  useEffect(() => {
    if (needsDocument) window.location.reload();
  }, [needsDocument]);

  return needsDocument ? null : children;
}
