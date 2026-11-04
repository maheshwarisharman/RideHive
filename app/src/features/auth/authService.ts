import { supabase } from '../../lib/supabase';
import { useAuthStore, ProfileData, PrivateProfileData } from './authStore';

export const authService = {
  /**
   * Direct email/password authentication (No OTP required)
   * Signs in if user exists, otherwise registers the user.
   */
  async signInWithCredentials(
    email: string,
    password: string
  ): Promise<{ error: Error | null; session: any }> {
    const cleanEmail = email.trim().toLowerCase();
    try {
      // 1. Attempt sign in
      const { data: signInData, error: signInError } = await supabase.auth.signInWithPassword({
        email: cleanEmail,
        password,
      });

      if (!signInError && signInData.session) {
        useAuthStore.getState().setSession(signInData.session);
        await authService.fetchProfiles(signInData.session.user.id);
        return { error: null, session: signInData.session };
      }

      // 2. If invalid credentials or user not found, attempt sign up
      const { data: signUpData, error: signUpError } = await supabase.auth.signUp({
        email: cleanEmail,
        password,
      });

      if (signUpError) {
        return { error: signUpError, session: null };
      }

      if (signUpData.session) {
        useAuthStore.getState().setSession(signUpData.session);
        await authService.fetchProfiles(signUpData.session.user.id);
        return { error: null, session: signUpData.session };
      }

      if (signUpData.user && !signUpData.session) {
        return {
          error: new Error(
            'Account created! In Supabase Dashboard > Authentication > Providers > Email, turn "Confirm email" OFF to sign in immediately without an email confirmation link.'
          ),
          session: null,
        };
      }

      return { error: signInError || null, session: null };
    } catch (err: any) {
      return { error: err, session: null };
    }
  },

  /**
   * Request 6-digit email OTP from Supabase Auth
   */
  async sendOtp(email: string): Promise<{ error: Error | null }> {
    try {
      const { error } = await supabase.auth.signInWithOtp({
        email: email.trim().toLowerCase(),
        options: {
          shouldCreateUser: true,
        },
      });

      if (error) return { error };
      useAuthStore.getState().setPendingEmail(email.trim().toLowerCase());
      return { error: null };
    } catch (err: any) {
      return { error: err };
    }
  },

  /**
   * Verify the 6-digit OTP code
   */
  async verifyOtp(email: string, token: string): Promise<{ error: Error | null; session: any }> {
    try {
      const { data, error } = await supabase.auth.verifyOtp({
        email: email.trim().toLowerCase(),
        token: token.trim(),
        type: 'email',
      });

      if (error) return { error, session: null };

      if (data.session) {
        useAuthStore.getState().setSession(data.session);
        await authService.fetchProfiles(data.session.user.id);
      }

      return { error: null, session: data.session };
    } catch (err: any) {
      return { error: err, session: null };
    }
  },

  /**
   * Fetch user public and private profile data
   */
  async fetchProfiles(userId: string): Promise<void> {
    try {
      const { data: profile } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', userId)
        .single();

      if (profile) {
        const mapped: ProfileData = {
          id: (profile as any).id,
          fullName: (profile as any).full_name,
          avatarUrl: (profile as any).avatar_url,
          branch: (profile as any).branch || null,
          batch: (profile as any).batch || null,
          privacyMode: (profile as any).privacy_mode || 'cohort',
          rideCount: (profile as any).ride_count || 0,
          ratingAvg: Number((profile as any).rating_avg) || 5.0,
          ratingCount: (profile as any).rating_count || 0,
        };
        useAuthStore.getState().setProfile(mapped);
      }

      const { data: privateProfile } = await supabase
        .from('profile_private')
        .select('*')
        .eq('user_id', userId)
        .single();

      if (privateProfile) {
        const mappedPrivate: PrivateProfileData = {
          phone: (privateProfile as any).phone,
          upiId: (privateProfile as any).upi_id,
          sharePhone: !!(privateProfile as any).share_phone,
          lateCancellations: (privateProfile as any).late_cancellations || 0,
        };
        useAuthStore.getState().setPrivateProfile(mappedPrivate);
      }
    } catch (err) {
      // Profile fetch can fail silently or log in dev
    }
  },

  /**
   * Complete user onboarding profile
   */
  async completeOnboarding(
    userId: string,
    fullName: string,
    avatarUrl?: string | null,
    phone?: string | null,
    upiId?: string | null,
    branch?: string | null,
    batch?: number | null,
    privacyMode: 'cohort' | 'masked' | 'full' = 'cohort',
    sharePhone: boolean = false
  ): Promise<{ error: Error | null }> {
    try {
      const { error: profileError } = await (supabase.from('profiles') as any).upsert({
        id: userId,
        full_name: fullName.trim(),
        avatar_url: avatarUrl || null,
        branch: branch?.trim() || null,
        batch: batch || null,
        privacy_mode: privacyMode,
        updated_at: new Date().toISOString(),
      });

      if (profileError) return { error: profileError };

      const { error: privateError } = await (supabase.from('profile_private') as any).upsert({
        user_id: userId,
        phone: phone ? phone.trim() : null,
        upi_id: upiId ? upiId.trim() : null,
        share_phone: sharePhone,
        updated_at: new Date().toISOString(),
      });

      if (privateError) return { error: privateError };

      await authService.fetchProfiles(userId);
      return { error: null };
    } catch (err: any) {
      return { error: err };
    }
  },

  /**
   * Sign out current user
   */
  async signOut(): Promise<void> {
    await supabase.auth.signOut();
    useAuthStore.getState().reset();
  },
};
