import { useCallback, useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { Frequency } from '@/plan/types';

export type SheetRequest =
  | { type: 'goal'; mandalaId: string }
  | { type: 'newMandala' }
  | { type: 'removeMandala'; mandalaId: string }
  | { type: 'clashes' }
  | { type: 'link'; actionId: string }
  | { type: 'area'; mandalaId: string; position: number }
  | { type: 'removeArea'; areaId: string }
  | { type: 'newAction'; areaId: string; position: number }
  | { type: 'suggestion'; areaId: string; kind: 'habit' | 'objective'; title: string }
  | { type: 'editAction'; actionId: string }
  /** `proposal` comes already chosen, and can be changed before saving. */
  | { type: 'frequency'; actionId: string; proposal?: Frequency }
  | { type: 'move'; actionId: string }
  | { type: 'remove'; actionId: string }
  | { type: 'archived'; areaId?: string }
  | { type: 'restore'; actionId: string }
  | { type: 'restoreArea'; areaId: string }
  /** Without an id it is a new one. */
  | { type: 'reward'; rewardId?: string }
  | { type: 'redeem'; rewardId: string }
  | { type: 'archivedRewards' }
  | { type: 'points' }
  /** What happened to the marks; opened from the indicator, not by a screen. */
  | { type: 'sync' }
  | { type: 'closeYear' }
  | { type: 'complete'; actionId: string }
  | { type: 'pause'; actionId: string };

type SheetState = { sheet?: SheetRequest } | null;

/**
 * The open sheet lives in the history entry, so the phone's Back button closes it.
 * Focus goes back to whatever opened it.
 *
 * The sheet of the marks belongs to the indicator, beside the screens: each side only looks after
 * its own, or the screen would take the focus the indicator is giving back.
 */
export function useSheet(ofMarks = false) {
  const location = useLocation();
  const navigate = useNavigate();
  const sheet = (location.state as SheetState)?.sheet;
  const opener = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  const open = sheet !== undefined && (sheet.type === 'sync') === ofMarks;
  // Closing twice would leave the screen.
  const closing = useRef(false);

  useEffect(() => {
    closing.current = false;
    if (wasOpen.current && !open) {
      const target = opener.current?.isConnected ? opener.current : document.querySelector<HTMLElement>('main h1');
      target?.focus({ preventScroll: true });
    }
    wasOpen.current = open;
  }, [open, location.key]);

  const address = location.pathname + location.search;

  const show = useCallback(
    (request: SheetRequest) => {
      if (open) {
        void navigate(address, { replace: true, state: { sheet: request } });
      } else {
        opener.current = document.activeElement as HTMLElement | null;
        void navigate(address, { state: { sheet: request } });
      }
    },
    [navigate, address, open],
  );

  const close = useCallback(() => {
    if (!open || closing.current) return;
    closing.current = true;
    void navigate(-1);
  }, [navigate, open]);

  return { sheet, show, close };
}
