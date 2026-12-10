"use client";

import GemsRecords from "./gems-records";
import { RECORD_CONFIGS, type RecordKind } from "./record-configs";

/**
 * Client entry for a simple record's page. The page (a server component)
 * passes only the record's name: the config holds functions, which cannot
 * cross from a server component to a client one.
 */
export default function GemsRecordsPage({ kind, canEdit }: { kind: RecordKind; canEdit: boolean }) {
  return <GemsRecords config={RECORD_CONFIGS[kind]} canEdit={canEdit} />;
}
