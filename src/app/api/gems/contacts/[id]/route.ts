import { updateOne } from "@/lib/gems/resource-routes";
import { contactsResource } from "@/lib/gems/resources";

// PATCH /api/gems/contacts/{id}   update a contact (deactivate with is_active: false)
export const dynamic = "force-dynamic";

export const { PATCH } = updateOne(contactsResource);
