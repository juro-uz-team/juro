const billingMonth=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Tashkent",year:"numeric",month:"2-digit"});

export function validCardExpiry(expiry:string,now=new Date()){
  return /^(0[1-9]|1[0-2])\d{2}$/.test(expiry)
    && "20"+expiry.slice(2)+"-"+expiry.slice(0,2)>=billingMonth.format(now);
}
