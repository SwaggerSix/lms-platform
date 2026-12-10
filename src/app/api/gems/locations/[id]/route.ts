import { updateOne } from "@/lib/gems/resource-routes";
import { locationsResource } from "@/lib/gems/resources";

// PATCH /api/gems/locations/{id}   update a location (deactivate with is_active: false)
export const dynamic = "force-dynamic";

export const { PATCH } = updateOne(locationsResource);
