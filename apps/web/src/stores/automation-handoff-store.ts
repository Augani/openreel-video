import { create } from "zustand";

export interface AutomationReviewPoint {
  id: string;
  time: number;
  label: string;
  reason?: string;
  severity?: "info" | "warning";
  resolved?: boolean;
}

export interface AutomationHandoffSession {
  projectId: string;
  taskId?: string;
  title: string;
  manifestUrl?: string;
  callbackUrl?: string;
  callbackToken?: string;
  mediaUrlById: Record<string, string>;
  reviewPoints: AutomationReviewPoint[];
  deliveredAt?: number;
  lastError?: string;
}

interface AutomationHandoffState {
  session: AutomationHandoffSession | null;
  refinePanelOpen: boolean;
  setSession: (session: AutomationHandoffSession | null) => void;
  setRefinePanelOpen: (open: boolean) => void;
  toggleReviewPoint: (id: string) => void;
  markDelivered: (timestamp?: number) => void;
  setDeliveryError: (error: string | undefined) => void;
  clearSession: () => void;
}

export const useAutomationHandoffStore = create<AutomationHandoffState>((set) => ({
  session: null,
  refinePanelOpen: false,

  setSession: (session) => set({ session }),

  setRefinePanelOpen: (refinePanelOpen) => set({ refinePanelOpen }),

  toggleReviewPoint: (id) =>
    set((state) => {
      if (!state.session) return state;
      return {
        session: {
          ...state.session,
          reviewPoints: state.session.reviewPoints.map((point) =>
            point.id === id ? { ...point, resolved: !point.resolved } : point,
          ),
        },
      };
    }),

  markDelivered: (timestamp = Date.now()) =>
    set((state) => {
      if (!state.session) return state;
      return {
        session: {
          ...state.session,
          deliveredAt: timestamp,
          lastError: undefined,
        },
      };
    }),

  setDeliveryError: (error) =>
    set((state) => {
      if (!state.session) return state;
      return {
        session: {
          ...state.session,
          lastError: error,
        },
      };
    }),

  clearSession: () => set({ session: null, refinePanelOpen: false }),
}));
