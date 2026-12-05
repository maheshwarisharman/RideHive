import { supabase } from '../../lib/supabase';

export interface RatingParams {
  poolId: string;
  toUserId: string;
  score: number; // 1 to 5
  tags?: string[];
  comments?: string;
}

export interface ReportParams {
  reportedUserId: string;
  poolId?: string;
  reason: string;
  details?: string;
}

export interface BlockedUserItem {
  id: string;
  blockedUserId: string;
  fullName: string;
  avatarUrl?: string | null;
  createdAt: string;
}

export interface SuppressedRouteEntry {
  hotspot_id: string | null;
  direction: string;
  label?: string;
}

export interface NotificationPrefs {
  pool_updates: boolean;
  chat_messages: boolean;
  departure_reminders: boolean;
  ride_alerts: boolean;
  payment_updates: boolean;
  nudge_join_suggested: boolean;
  nudge_shift_departure: boolean;
  nudge_invite_open: boolean;
  suppressed_routes: SuppressedRouteEntry[];
}

export const safetyService = {
  /**
   * Submit post-ride rating (1 to 5 stars)
   */
  async submitRating(
    params: RatingParams
  ): Promise<{ success: boolean; error?: any }> {
    try {
      const { data: userRes } = await supabase.auth.getUser();
      const user = userRes?.user;
      if (!user) return { success: false, error: new Error('User not authenticated') };

      const { error } = await (supabase.from('ratings') as any).insert({
        pool_id: params.poolId,
        from_user_id: user.id,
        to_user_id: params.toUserId,
        score: Math.min(5, Math.max(1, params.score)),
        tags: params.tags || [],
        comments: params.comments || null,
      });

      if (error) return { success: false, error };
      return { success: true };
    } catch (err) {
      return { success: false, error: err };
    }
  },

  /**
   * Submit trust & safety report against a user
   */
  async reportUser(
    params: ReportParams
  ): Promise<{ success: boolean; error?: any }> {
    try {
      const { data: userRes } = await supabase.auth.getUser();
      const user = userRes?.user;
      if (!user) return { success: false, error: new Error('User not authenticated') };

      const { error } = await (supabase.from('reports') as any).insert({
        reporter_id: user.id,
        reported_user_id: params.reportedUserId,
        pool_id: params.poolId || null,
        reason: params.reason,
        details: params.details || null,
      });

      if (error) return { success: false, error };
      return { success: true };
    } catch (err) {
      return { success: false, error: err };
    }
  },

  /**
   * Block a user so their pools no longer appear in search results
   */
  async blockUser(blockedUserId: string): Promise<{ success: boolean; error?: any }> {
    try {
      const { data: userRes } = await supabase.auth.getUser();
      const user = userRes?.user;
      if (!user) return { success: false, error: new Error('User not authenticated') };

      const { error } = await (supabase.from('blocks') as any).insert({
        blocker_id: user.id,
        blocked_user_id: blockedUserId,
      });

      if (error) return { success: false, error };
      return { success: true };
    } catch (err) {
      return { success: false, error: err };
    }
  },

  /**
   * Unblock a user
   */
  async unblockUser(blockedUserId: string): Promise<{ success: boolean; error?: any }> {
    try {
      const { data: userRes } = await supabase.auth.getUser();
      const user = userRes?.user;
      if (!user) return { success: false, error: new Error('User not authenticated') };

      const { error } = await (supabase.from('blocks') as any)
        .delete()
        .eq('blocker_id', user.id)
        .eq('blocked_user_id', blockedUserId);

      if (error) return { success: false, error };
      return { success: true };
    } catch (err) {
      return { success: false, error: err };
    }
  },

  /**
   * Fetch all users blocked by the active user
   */
  async fetchBlockedUsers(): Promise<BlockedUserItem[]> {
    try {
      const { data: userRes } = await supabase.auth.getUser();
      const user = userRes?.user;
      if (!user) return [];

      const { data, error } = await (supabase.from('blocks') as any)
        .select(`
          id,
          blocked_user_id,
          created_at,
          blocked:profiles!blocks_blocked_user_id_fkey(full_name, avatar_url)
        `)
        .eq('blocker_id', user.id);

      if (error || !data) return [];

      return data.map((row: any) => ({
        id: row.id,
        blockedUserId: row.blocked_user_id,
        fullName: row.blocked?.full_name || 'Blocked User',
        avatarUrl: row.blocked?.avatar_url || null,
        createdAt: row.created_at,
      }));
    } catch {
      return [];
    }
  },

  /**
   * Fetch notification preferences
   */
  async fetchNotificationPrefs(): Promise<NotificationPrefs> {
    const defaultPrefs: NotificationPrefs = {
      pool_updates: true,
      chat_messages: true,
      departure_reminders: true,
      ride_alerts: true,
      payment_updates: true,
      nudge_join_suggested: true,
      nudge_shift_departure: true,
      nudge_invite_open: true,
      suppressed_routes: [],
    };

    try {
      const { data: userRes } = await supabase.auth.getUser();
      const user = userRes?.user;
      if (!user) return defaultPrefs;

      const { data, error } = await (supabase.from('notification_prefs') as any)
        .select('*')
        .eq('user_id', user.id)
        .single();

      if (error || !data) return defaultPrefs;

      return {
        pool_updates: data.pool_updates ?? true,
        chat_messages: data.chat_messages ?? true,
        departure_reminders: data.departure_reminders ?? true,
        ride_alerts: data.ride_alerts ?? true,
        payment_updates: data.payment_updates ?? true,
        nudge_join_suggested: data.nudge_join_suggested ?? true,
        nudge_shift_departure: data.nudge_shift_departure ?? true,
        nudge_invite_open: data.nudge_invite_open ?? true,
        suppressed_routes: Array.isArray(data.suppressed_routes) ? data.suppressed_routes : [],
      };
    } catch {
      return defaultPrefs;
    }
  },

  /**
   * Update notification preferences
   */
  async updateNotificationPrefs(
    prefs: Partial<NotificationPrefs>
  ): Promise<{ success: boolean; error?: any }> {
    try {
      const { data: userRes } = await supabase.auth.getUser();
      const user = userRes?.user;
      if (!user) return { success: false, error: new Error('User not authenticated') };

      const { error } = await (supabase.from('notification_prefs') as any).upsert(
        {
          user_id: user.id,
          ...prefs,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_id' }
      );

      if (error) return { success: false, error };
      return { success: true };
    } catch (err) {
      return { success: false, error: err };
    }
  },

  /**
   * Update user coordination details (phone, UPI, etc.)
   */
  async updateCoordinationDetails(params: {
    phone?: string;
    upiId?: string;
    sharePhone?: boolean;
  }): Promise<{ success: boolean; error?: any }> {
    try {
      const { data: userRes } = await supabase.auth.getUser();
      const user = userRes?.user;
      if (!user) return { success: false, error: new Error('User not authenticated') };

      if (params.upiId !== undefined) {
        await (supabase.from('profiles') as any)
          .update({ upi_id: params.upiId.trim() || null })
          .eq('id', user.id);
      }

      const privateUpdates: any = { user_id: user.id };
      if (params.phone !== undefined) {
        privateUpdates.phone = params.phone.trim() || null;
      }
      if (params.sharePhone !== undefined) {
        privateUpdates.share_phone = params.sharePhone;
      }

      if (params.phone !== undefined || params.sharePhone !== undefined) {
        await (supabase.from('profile_private') as any).upsert(
          privateUpdates,
          { onConflict: 'user_id' }
        );
      }

      return { success: true };
    } catch (err) {
      return { success: false, error: err };
    }
  },

  /**
   * Update user privacy and identity display settings
   */
  async updatePrivacySettings(params: {
    branch?: string | null;
    batch?: number | null;
    privacyMode?: 'cohort' | 'masked' | 'full';
    sharePhone?: boolean;
  }): Promise<{ success: boolean; error?: any }> {
    try {
      const { data: userRes } = await supabase.auth.getUser();
      const user = userRes?.user;
      if (!user) return { success: false, error: new Error('User not authenticated') };

      const profileUpdates: any = {};
      if (params.branch !== undefined) profileUpdates.branch = params.branch?.trim() || null;
      if (params.batch !== undefined) profileUpdates.batch = params.batch;
      if (params.privacyMode !== undefined) profileUpdates.privacy_mode = params.privacyMode;

      if (Object.keys(profileUpdates).length > 0) {
        profileUpdates.updated_at = new Date().toISOString();
        const { error: pErr } = await (supabase.from('profiles') as any)
          .update(profileUpdates)
          .eq('id', user.id);
        if (pErr) return { success: false, error: pErr };
      }

      if (params.sharePhone !== undefined) {
        const { error: privErr } = await (supabase.from('profile_private') as any).upsert(
          {
            user_id: user.id,
            share_phone: params.sharePhone,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'user_id' }
        );
        if (privErr) return { success: false, error: privErr };
      }

      return { success: true };
    } catch (err) {
      return { success: false, error: err };
    }
  },

  /**
   * Delete account permanently
   */
  async deleteAccount(): Promise<{ success: boolean; error?: any }> {
    try {
      const { data: userRes } = await supabase.auth.getUser();
      const user = userRes?.user;
      if (!user) return { success: false, error: new Error('User not authenticated') };

      // Anonymize public profile
      await (supabase.from('profiles') as any)
        .update({
          full_name: 'Deleted User',
          avatar_url: null,
          upi_id: null,
        })
        .eq('id', user.id);

      // Delete private info and tokens
      await (supabase.from('profile_private') as any).delete().eq('user_id', user.id);
      await (supabase.from('device_tokens') as any).delete().eq('user_id', user.id);

      // Sign out
      await supabase.auth.signOut();
      return { success: true };
    } catch (err) {
      return { success: false, error: err };
    }
  },

  async restoreSuppressedRoute(
    entry: SuppressedRouteEntry,
    currentRoutes: SuppressedRouteEntry[]
  ): Promise<{ success: boolean; nextRoutes: SuppressedRouteEntry[] }> {
    const nextRoutes = currentRoutes.filter(
      (r) => !(r.hotspot_id === entry.hotspot_id && r.direction === entry.direction)
    );
    const res = await safetyService.updateNotificationPrefs({ suppressed_routes: nextRoutes });
    return { success: res.success, nextRoutes };
  },

  async updateWomenOnlyEligible(eligible: boolean): Promise<boolean> {
    const { data: userRes } = await supabase.auth.getUser();
    const user = userRes?.user;
    if (!user) return false;
    const { error } = await supabase
      .from('profiles')
      .update({ women_only_eligible: eligible })
      .eq('id', user.id);
    return !error;
  },
};
