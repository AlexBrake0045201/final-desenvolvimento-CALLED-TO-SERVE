import { useMemo } from 'react';

export function detectIsMobile(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false;
  }
  return (
    /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) ||
    window.innerWidth < 768
  );
}

export function useIsMobile(): boolean {
  return useMemo(() => detectIsMobile(), []);
}
