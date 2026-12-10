import { updateOne } from "@/lib/gems/resource-routes";
import { customersResource } from "@/lib/gems/resources";

// PATCH /api/gems/customers/{id}   update a customer (deactivate with is_active: false)
export const dynamic = "force-dynamic";

export const { PATCH } = updateOne(customersResource);
