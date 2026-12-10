import { listAndCreate } from "@/lib/gems/resource-routes";
import { locationsResource } from "@/lib/gems/resources";

// GET  /api/gems/locations   list (filters, ?q=, ?include_inactive=true, paging)
// POST /api/gems/locations   create a location
// Access and behaviour: see src/lib/gems/resource-routes.ts.
export const dynamic = "force-dynamic";

export const { GET, POST } = listAndCreate(locationsResource);
