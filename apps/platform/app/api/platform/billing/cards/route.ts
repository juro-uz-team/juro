import {cardCommand,manageCards} from "../../../../../lib/billing/click-cards";
import {BillingDomainError} from "../../../../../lib/billing/checkout-service";
import {parseJsonRequest} from "../../../../../lib/auth/input";
import {assertSafeWrite,requireApiUser,withApiErrors} from "../../../../../lib/document-builder/auth/api";
import {requireSelectedWorkspace} from "../../../../../lib/platform/workspace";

export const POST=withApiErrors(async function POST(request:Request){
  assertSafeWrite(request);
  const user=await requireApiUser();
  const workspace=await requireSelectedWorkspace(user,request.headers.get("x-juro-workspace-id"));
  if(workspace.role!=="owner") return Response.json({code:"FORBIDDEN"},{status:403});
  const body=await parseJsonRequest(request,cardCommand,1024);
  if(!body.ok) return Response.json({code:"INVALID_INPUT"},{status:400});
  try {
    const result=await manageCards({workspaceId:workspace.id,userId:user.id},body.data);
    return Response.json(result,{headers:{"cache-control":"private, no-store"}});
  } catch(error){
    return Response.json({code:"PAYMENT_METHOD_UNAVAILABLE"},{status:error instanceof BillingDomainError ? error.status:503});
  }
});
