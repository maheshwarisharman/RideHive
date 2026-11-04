export type PrivacyMode = 'cohort' | 'masked' | 'full';

export interface PrivacyProfileInput {
  fullName?: string | null;
  branch?: string | null;
  batch?: number | null;
  privacyMode?: PrivacyMode | null;
}

/**
 * Returns formatted academic cohort label, e.g. "CSE '26" or "MBA '25".
 */
export function formatCohort(branch?: string | null, batch?: number | null): string {
  const cleanBranch = branch?.trim();
  const batchYear = batch ? String(batch).slice(-2) : null;

  if (cleanBranch && batchYear) {
    return `${cleanBranch} '${batchYear}`;
  }
  if (cleanBranch) {
    return cleanBranch;
  }
  if (batchYear) {
    return `Batch '${batchYear}`;
  }
  return 'BMU Student';
}

/**
 * Computes display identity based on privacy mode:
 * - 'cohort': "CSE '26"
 * - 'masked': "Sharman M. (CSE '26)"
 * - 'full': "Sharman Maheshwari"
 */
export function getDisplayName(profile: PrivacyProfileInput, forcedMode?: PrivacyMode): string {
  const mode = forcedMode || profile.privacyMode || 'cohort';
  const cohort = formatCohort(profile.branch, profile.batch);
  const fullName = profile.fullName?.trim() || 'Student';

  if (mode === 'cohort') {
    return cohort;
  }

  if (mode === 'masked') {
    const parts = fullName.split(/\s+/).filter(Boolean);
    const firstName = parts[0] || 'Student';
    const lastInitial = parts.length > 1 && parts[1]?.[0] ? `${parts[1][0].toUpperCase()}.` : '';
    const namePart = lastInitial ? `${firstName} ${lastInitial}` : firstName;
    return `${namePart} (${cohort})`;
  }

  // mode === 'full'
  return fullName || cohort;
}

/**
 * Extracts compact initials suitable for monochromatic avatars,
 * handling both cohort labels ("CSE '26" -> "CS") and full names.
 */
export function getAvatarInitials(name: string): string {
  if (!name) return 'BM';
  const clean = name.replace(/['"().]+/g, '').trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'BM';

  // If single word or second part is a batch number (e.g. "CSE 26")
  if (parts.length === 1 || (parts.length > 1 && /^\d+$/.test(parts[1]))) {
    return parts[0].slice(0, 2).toUpperCase();
  }

  return (parts[0][0] + (parts[1]?.[0] || '')).toUpperCase();
}
