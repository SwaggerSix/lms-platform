import { listAndCreate } from "@/lib/gems/resource-routes";
import { contactsResource } from "@/lib/gems/resources";

// GET  /api/gems/contacts   list (filters, ?q=, ?include_inactive=true, paging)
// POST /api/gems/contacts   create a contact
// Access and behaviour: see src/lib/gems/resource-routes.ts.
export const dynamic = "force-dynamic";

export const { GET, POST } = listAndCreate(contactsResource);
