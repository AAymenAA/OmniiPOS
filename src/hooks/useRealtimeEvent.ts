import { useEffect, useRef } from 'react';
import { useApp } from '../context/AppContext';
import type { RealtimeEventType, RealtimeMessage } from '../types/omnipos';

export function useRealtimeEvent(
  events: RealtimeEventType | RealtimeEventType[],
  handler: (msg: RealtimeMessage) => void
) {
  const { subscribeRealtime } = useApp();
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  const eventKey = Array.isArray(events) ? events.join(',') : events;

  useEffect(() => {
    const allowed = new Set<RealtimeEventType>(
      (Array.isArray(events) ? events : [events]) as RealtimeEventType[]
    );
    return subscribeRealtime((msg) => {
      if (allowed.has(msg.event)) {
        handlerRef.current(msg);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventKey, subscribeRealtime]);
}
