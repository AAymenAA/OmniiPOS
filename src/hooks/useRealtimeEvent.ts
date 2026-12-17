import { useEffect, useRef } from 'react';
import { useApp } from '../context/AppContext';
import type { RealtimeEventType, RealtimeMessage } from '../types/omnipos';

export function useRealtimeEvent(
  events: RealtimeEventType | RealtimeEventType[],
  handler: (msg: RealtimeMessage) => void,
  options?: { debounceMs?: number }
) {
  const { subscribeRealtime } = useApp();
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  const eventKey = Array.isArray(events) ? events.join(',') : events;
  const debounceMs = Math.max(0, options?.debounceMs ?? 0);

  useEffect(() => {
    const allowed = new Set<RealtimeEventType>(
      (Array.isArray(events) ? events : [events]) as RealtimeEventType[]
    );
    let debounceTimer: number | null = null;

    const unsubscribe = subscribeRealtime((msg) => {
      if (!allowed.has(msg.event)) return;
      if (debounceMs <= 0) {
        handlerRef.current(msg);
        return;
      }
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
      }
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        handlerRef.current(msg);
      }, debounceMs);
    });

    return () => {
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
      }
      unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventKey, subscribeRealtime, debounceMs]);
}
