import { useEffect, useState, useCallback } from 'react';

// Hook toast. Pemakaian:
//   const { toast, toastProps } = useToast();
//   toast('Tersimpan.');  ... <Toast {...toastProps} />
export function useToast() {
  const [state, setState] = useState({ message: '', show: false, variant: 'success', id: 0 });

  const toast = useCallback((message, variant = 'success') => setState((s) => ({ message, show: true, variant, id: s.id + 1 })), []);
  const hide = useCallback(() => setState((s) => ({ ...s, show: false })), []);

  useEffect(() => {
    if (!state.show) return;
    const t = setTimeout(hide, 2400);
    return () => clearTimeout(t);
  }, [state.show, state.id, hide]);

  return { toast, toastProps: { ...state } };
}

export default useToast;
