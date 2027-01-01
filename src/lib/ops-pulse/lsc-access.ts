import {isCompanyOwner, hasPermission, type AuthorizationContext} from "@/lib/authorization";

export const lscCompany="43866344-b550-4e8a-9a2d-9d23f3d8a997";
export function mayConnectLsc(auth: AuthorizationContext | null): auth is AuthorizationContext {
  return !!auth && auth.companyId===lscCompany && !auth.isPreview && !auth.readOnly &&
    isCompanyOwner(auth) && hasPermission(auth,"ops_losses","edit");
}
