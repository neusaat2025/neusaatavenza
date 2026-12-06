export function splitOrderPayment(received: number, outstanding: number) {
  const safeReceived = Math.max(0, received);
  const safeOutstanding = Math.max(0, outstanding);
  const appliedAmount = Math.min(safeReceived, safeOutstanding);
  return {
    appliedAmount,
    creditAmount: Math.max(0, safeReceived - appliedAmount),
    remainingOutstanding: Math.max(0, safeOutstanding - appliedAmount),
  };
}
