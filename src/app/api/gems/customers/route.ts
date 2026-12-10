import { listAndCreate } from "@/lib/gems/resource-routes";
import { customersResource } from "@/lib/gems/resources";

// GET  /api/gems/customers   list (filters, ?q=, ?include_inactive=true, paging)
// POST /api/gems/customers   create a customer
// Access and behaviour: see src/lib/gems/resource-routes.ts.
export const dynamic = "force-dynamic";

export const { GET, POST } = listAndCreate(customersResource);
