import { useCallback, useEffect, useRef } from 'react';

import { LatestValueSender } from '../services/latestValueSender';

type Options = ConstructorParameters<typeof LatestValueSender>[0];

export function useLatestValueSender(connectionKey: string | null, options: Options) {
  const optionsRef = useRef(options);
  const senderRef = useRef<LatestValueSender | null>(null);
  optionsRef.current = options;

  useEffect(() => {
    if (connectionKey === null) return;
    const sender = new LatestValueSender({
      send: value => optionsRef.current.send(value),
      confirm: (value, signal) => optionsRef.current.confirm(value, signal),
      onSettled: value => optionsRef.current.onSettled(value),
      onError: (error, hasPendingValue) => optionsRef.current.onError(error, hasPendingValue),
    });
    senderRef.current = sender;
    return () => {
      sender.dispose();
      if (senderRef.current === sender) senderRef.current = null;
    };
  }, [connectionKey]);

  return useCallback((value: number) => senderRef.current?.request(value), []);
}
