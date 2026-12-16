import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import CertificationsClient, { type CertificationItem } from './certifications-client';
import { createServiceClient } from "@/lib/supabase/service";
import { expiringSoon } from '@/lib/certifications/status';
import { requiredCourseIds } from '@/lib/certifications/requirements';

const GRADIENTS = [
  'from-green-500 to-emerald-600',
  'from-blue-500 to-primary-600',
  'from-purple-500 to-violet-600',
  'from-amber-500 to-orange-600',
  'from-red-500 to-rose-600',
  'from-pink-500 to-fuchsia-600',
  'from-cyan-500 to-teal-600',
  'from-yellow-500 to-amber-600',
];

export default async function CertificationsPage() {
  const supabase = await createClient();
  const service = createServiceClient();

  // Auth check
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    redirect('/login');
  }

  // Verify user exists in users table
  const { data: dbUser } = await service
    .from('users')
    .select('id')
    .eq('auth_id', user.id)
    .single();

  if (!dbUser) {
    redirect('/login');
  }

  // Fetch certifications with linked course/path names
  const { data: rows } = await service
    .from('certifications')
    .select('*, completion_course:courses!course_id(title), award_course:courses!award_requires_course_id(title), recertification_course:courses!recertification_course_id(title), recertification_path:learning_paths!recertification_path_id(title)')
    .order('created_at', { ascending: false });

  // A credential that needs several courses lists them in
  // award_requires_course_ids, which has no foreign key to embed: look the
  // titles up here so its card can name them.
  const manyIds = [...new Set((rows ?? []).flatMap((r: any) => (r.award_requires_course_ids ?? []) as string[]))];
  const titleById = new Map<string, string>();
  if (manyIds.length > 0) {
    const { data: titled } = await service.from('courses').select('id, title').in('id', manyIds);
    for (const c of titled ?? []) titleById.set(c.id, c.title);
  }

  // Fetch user_certifications status counts grouped by certification_id
  const { data: statusRows } = await service
    .from('user_certifications')
    .select('certification_id, status, expires_at')
    .limit(5000);

  // Hand-ins nobody has marked yet (staff-awarded certifications).
  const { data: unmarked } = await service
    .from('certification_submissions')
    .select('certification_id')
    .eq('status', 'submitted')
    .limit(5000);
  const unmarkedMap: Record<string, number> = {};
  for (const row of unmarked ?? []) {
    unmarkedMap[row.certification_id] = (unmarkedMap[row.certification_id] ?? 0) + 1;
  }
  const expiringMap: Record<string, number> = {};
  for (const row of statusRows ?? []) {
    if (expiringSoon(row.expires_at, row.status)) {
      expiringMap[row.certification_id] = (expiringMap[row.certification_id] ?? 0) + 1;
    }
  }

  // Aggregate counts per certification
  const countsMap: Record<string, { issued: number; active: number; expired: number }> = {};
  for (const row of statusRows ?? []) {
    const cid = row.certification_id;
    if (!countsMap[cid]) {
      countsMap[cid] = { issued: 0, active: 0, expired: 0 };
    }
    countsMap[cid].issued += 1;
    if (row.status === 'active') {
      countsMap[cid].active += 1;
    } else if (row.status === 'expired' || row.status === 'revoked') {
      countsMap[cid].expired += 1;
    }
  }

  // Current staff-awarded credentials first, then course certificates;
  // retired ones (status inactive) last, marked and without Award.
  const rank = (r: any) => (r.status !== 'active' ? 2 : r.course_id ? 1 : 0);
  const ordered = [...(rows ?? [])].sort((a: any, b: any) => rank(a) - rank(b));

  const certifications: CertificationItem[] = ordered.map((row: any, index: number) => {
    const counts = countsMap[row.id] ?? { issued: 0, active: 0, expired: 0 };

    // Determine validity period display
    let validityPeriod = 'No expiration';
    if (row.validity_months) {
      validityPeriod = row.validity_months === 1
        ? '1 month'
        : `${row.validity_months} months`;
    }

    // Determine linked course or path name
    const needed = requiredCourseIds(row);
    const neededTitles = needed.map((cid) => titleById.get(cid)).filter(Boolean);
    const linkedCourse =
      (row as any).completion_course?.title ??
      (row as any).award_course?.title ??
      (neededTitles.length > 0 ? neededTitles.join(', ') : undefined) ??
      (row as any).recertification_course?.title ??
      (row as any).recertification_path?.title ??
      'None';

    return {
      id: row.id,
      name: row.name ?? 'Untitled Certification',
      description: row.description ?? '',
      validityPeriod,
      linkedCourse,
      issuedCount: counts.issued,
      activeCount: counts.active,
      expiredCount: counts.expired,
      expiringSoonCount: expiringMap[row.id] ?? 0,
      unmarkedCount: unmarkedMap[row.id] ?? 0,
      color: row.status !== 'active' ? 'from-gray-400 to-gray-500' : GRADIENTS[index % GRADIENTS.length],
      kind: row.course_id ? 'course' : 'award',
      retired: row.status !== 'active',
      canEnroll: needed.length > 0 || !!row.course_id,
      // A course the credential needs that no longer exists (ids listed, no such course).
      missingCourses: (row.award_requires_course_ids ?? []).length > 0 ? needed.length - neededTitles.length : 0,
    };
  });

  return <CertificationsClient certifications={certifications} />;
}
