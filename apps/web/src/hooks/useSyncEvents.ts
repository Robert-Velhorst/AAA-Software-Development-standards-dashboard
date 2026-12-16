import { useEffect, useState } from 'react';
import { invalidateCachePrefix } from '../lib/swrCache';

export interface LiveEventStatus {
  connected: boolean;
  lastEventAt: string | null;
  lastEventType: string | null;
}

export function useSyncEvents(enabled: boolean, onRefreshSignal: () => void): LiveEventStatus {
  const [status, setStatus] = useState<LiveEventStatus>({
    connected: false,
    lastEventAt: null,
    lastEventType: null,
  });

  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') {
      return;
    }

    const source = new EventSource('/api/v1/events');

    const handleUpdate = (type: string) => {
      invalidateCachePrefix('/api/v1/');
      setStatus({
        connected: true,
        lastEventAt: new Date().toISOString(),
        lastEventType: type,
      });
      onRefreshSignal();
    };

    source.addEventListener('connected', () => {
      setStatus((prev) => ({ ...prev, connected: true }));
    });
    source.addEventListener('sync.completed', () => {
      handleUpdate('sync.completed');
    });
    source.addEventListener('repo.updated', () => {
      handleUpdate('repo.updated');
    });
    source.addEventListener('waiver.changed', () => {
      handleUpdate('waiver.changed');
    });
    source.addEventListener('snapshot.imported', () => {
      handleUpdate('snapshot.imported');
    });

    source.onerror = () => {
      setStatus((prev) => ({ ...prev, connected: false }));
    };

    return () => {
      source.close();
    };
  }, [enabled, onRefreshSignal]);

  return status;
}
