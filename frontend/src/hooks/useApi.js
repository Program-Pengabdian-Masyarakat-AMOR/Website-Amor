import { useCallback, useEffect, useRef, useState } from 'react';

// Hook fetch standar: menangani state loading / data / error + reload.
// Pemakaian: const { data, loading, error, reload } = useApi(() => api.get('/...'), []);
export function useApi(fetcher, deps = []) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const active = useRef(false);
  const generation = useRef(0);

  // fetcher di-memo lewat deps yang dioper pemanggil.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(fetcher, deps);

  const load = useCallback(async () => {
    if (!active.current) return;
    const requestId = ++generation.current;
    setLoading(true);
    setError(null);
    try {
      const res = await run();
      if (active.current && requestId === generation.current) setData(res);
    } catch (err) {
      if (active.current && requestId === generation.current) setError(err);
    } finally {
      if (active.current && requestId === generation.current) setLoading(false);
    }
  }, [run]);

  useEffect(() => {
    active.current = true;
    load();
    return () => {
      active.current = false;
    };
  }, [load]);

  return { data, loading, error, reload: load };
}

export default useApi;
