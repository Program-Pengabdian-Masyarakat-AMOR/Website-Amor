// Toast terkontrol. Hook pendamping ada di hooks/useToast.js.
export default function Toast({ message, show, variant = 'success' }) {
  const tone = variant === 'error' ? 'text-critical' : variant === 'warning' ? 'text-warning' : 'text-[#8FC489]';
  return (
    <div
      className={`fixed bottom-[26px] left-1/2 -translate-x-1/2 z-[200] flex w-max max-w-[min(720px,calc(100vw_-_32px))] items-center gap-[10px] bg-tinta text-[#F4F0E9] text-[14px] font-medium px-5 py-[13px] rounded-md shadow-2 transition-all duration-200 ${
        show ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-5 pointer-events-none'
      }`}
      role="status"
      aria-live="polite"
      aria-hidden={!show}
      data-state={show ? 'visible' : 'hidden'}
    >
      <svg viewBox="0 0 24 24" className={`w-[17px] h-[17px] shrink-0 ${tone}`} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
        {variant === 'success' ? (
          <path d="m20 6-11 11-5-5" />
        ) : (
          <>
            <circle cx="12" cy="12" r="9" />
            <path d="M12 8v5" />
            <path d="M12 16h.01" />
          </>
        )}
      </svg>
      <span className="min-w-0 [overflow-wrap:anywhere]">{message}</span>
    </div>
  );
}
