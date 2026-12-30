/** One tile of the shell, open on one side. The bar is a request at the gate. */
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} aria-hidden="true" className="logo">
      <path d="M24.500 8.200 16 3.300 5 9.650v12.700L16 28.700l8.500-4.900" fill="none" stroke="currentColor" strokeWidth="3.400" strokeLinejoin="round" strokeLinecap="round" />
      <path d="M14.500 16H28" stroke="#a78bfa" strokeWidth="4.600" strokeLinecap="round" />
    </svg>
  );
}
