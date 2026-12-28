type Settings = Record<string,string|undefined>;
const integer = /^-?\d{1,9}$/;

/** Merchant payment statuses, Shop callback errors and card debit errors are separate code sets. */
export function clickRecoveryStatuses(prefix:"CLICK"|"CLICK_SPLIT"="CLICK", env:Settings=process.env) {
  if (env[prefix+"_STATUS_RECOVERY_APPROVED"]!=="true") return null;
  const names = ["PAID","CANCELLED","REFUNDED"];
  const raw = names.map(name => env[prefix+"_STATUS_"+name]);
  const supplied = raw.filter((code):code is string => !!code);
  if (!supplied.length || supplied.some(code=>!integer.test(code)) || new Set(supplied.map(Number)).size!==supplied.length) return null;
  const [paid,cancelled,refunded] = raw.map(code=>code ? Number(code) : undefined);
  return {paid,cancelled,refunded};
}

function declineCodes(list:string|undefined) {
  if (!list) return [];
  const codes = list.split(",").map(code=>code.trim());
  if (codes.some(code=>!integer.test(code) || [0,-12,-16].includes(Number(code)))) return [];
  return codes.map(Number);
}

export function clickDecline(code:number|undefined, env:Settings=process.env) {
  const definitive = declineCodes(env.CLICK_DECLINE_CODES);
  if (typeof code!=="number" || !definitive.includes(code)) return null;
  const retryable = declineCodes(env.CLICK_RETRYABLE_CODES);
  return retryable.includes(code) && retryable.every(item=>definitive.includes(item)) ? "retryable" : "final";
}
