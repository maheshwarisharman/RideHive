import { formatCohort, getDisplayName, getAvatarInitials } from '../privacy';

describe('Privacy Helpers', () => {
  describe('formatCohort', () => {
    it('formats branch and batch into academic cohort tag', () => {
      expect(formatCohort('CSE', 2026)).toBe("CSE '26");
      expect(formatCohort('ECE', 2025)).toBe("ECE '25");
      expect(formatCohort('MBA', 2024)).toBe("MBA '24");
    });

    it('handles missing batch or branch gracefully', () => {
      expect(formatCohort('CSE', null)).toBe('CSE');
      expect(formatCohort(null, 2026)).toBe("Batch '26");
      expect(formatCohort(null, null)).toBe('BMU Student');
    });
  });

  describe('getDisplayName', () => {
    const profile = {
      fullName: 'Aarav Sharma',
      branch: 'CSE',
      batch: 2026,
    };

    it('returns cohort only when privacy_mode is cohort', () => {
      expect(getDisplayName({ ...profile, privacyMode: 'cohort' })).toBe("CSE '26");
    });

    it('returns masked handle when privacy_mode is masked', () => {
      expect(getDisplayName({ ...profile, privacyMode: 'masked' })).toBe("Aarav S. (CSE '26)");
    });

    it('returns full legal name when privacy_mode is full', () => {
      expect(getDisplayName({ ...profile, privacyMode: 'full' })).toBe('Aarav Sharma');
    });

    it('defaults to cohort mode when not specified', () => {
      expect(getDisplayName({ fullName: 'Priya Verma', branch: 'ECE', batch: 2025 })).toBe("ECE '25");
    });

    it('handles single-word names in masked mode', () => {
      expect(getDisplayName({ fullName: 'Rohan', branch: 'ME', batch: 2024, privacyMode: 'masked' })).toBe("Rohan (ME '24)");
    });
  });

  describe('getAvatarInitials', () => {
    it('extracts two letters from cohort tag', () => {
      expect(getAvatarInitials("CSE '26")).toBe('CS');
    });

    it('extracts first and last initials from full name', () => {
      expect(getAvatarInitials('Aarav Sharma')).toBe('AS');
    });

    it('handles masked handles cleanly', () => {
      expect(getAvatarInitials("Aarav S. (CSE '26)")).toBe('AS');
    });
  });
});

